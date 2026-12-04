// Artifact 是独立于消息的工作台实体：存进去、刷新后读回来、编辑追加版本、回滚。
// 这里是最容易在「服务端化」时改坏的一层，单测先把它钉住。
import test from "node:test";
import assert from "node:assert/strict";

import { LocalArtifactStore, opsOf, snapshotOf } from "./artifact.ts";

/** 内存版 localStorage，模拟浏览器页面刷新（换一个 store 实例但共享 storage）。 */
function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
}

const CREATE_OPS = [
  {
    version: "1.0",
    createSurface: {
      surfaceId: "workbench",
      catalogId: "bluecloud/workbench@1",
      components: [
        { id: "root", component: "WorkbenchPage", purpose: "盯进度", children: ["m0"] },
        { id: "m0", component: "ModuleCard", title: "项目概览", index: 0, items: ["进行中"] },
      ],
    },
  },
];

test("Artifact 独立于聊天消息存在，刷新后能原样读回", async () => {
  const storage = memoryStorage();
  const store = new LocalArtifactStore(storage);
  const created = await store.create({
    title: "项目管理工作台",
    purpose: "盯进度",
    ops: CREATE_OPS,
  });
  assert.ok(created.id, "Artifact 有自己的 id，不再靠消息定位");
  assert.equal(created.currentVersion, 1, "新建即第 1 版");
  assert.equal(created.visibility, "private", "本地原型默认私有，权限字段已就位");
  assert.equal(created.catalogId, "bluecloud/workbench@1", "记录目录 id，换目录时能识别旧版本");

  // 模拟页面刷新：丢掉 store 实例，只保留 localStorage
  const afterReload = new LocalArtifactStore(storage);
  const reopened = await afterReload.get(created.id);
  assert.ok(reopened, "刷新后还能按 id 打开同一个 Artifact");
  assert.equal(reopened.title, "项目管理工作台");
  assert.deepEqual(opsOf(reopened), CREATE_OPS, "A2UI 操作序列完整保存，渲染器可直接回放");

  const list = await afterReload.list();
  assert.equal(list.length, 1, "Artifact 可独立列举，不依赖消息历史");
});

test("追加操作生成新版本，历史版本不被改写", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const created = await store.create({ title: "V1", ops: CREATE_OPS });

  const update = [{ version: "1.0", updateComponents: { components: [{ id: "m0", component: "ModuleCard", title: "进度看板" }] } }];
  const v2 = await store.appendOps(created.id, update, { label: "改名" });
  assert.equal(v2.currentVersion, 2);
  assert.equal(v2.versions.length, 2);
  assert.equal(v2.versions[0].ops.length, 1, "第 1 版的操作没被改写");
  assert.equal(v2.versions[1].label, "改名");
  assert.deepEqual(opsOf(v2), [...CREATE_OPS, ...update], "当前版本 = 历史 + 本次追加");

  const v1 = (await store.get(created.id)).versions[0];
  assert.deepEqual(v1.ops, CREATE_OPS, "旧版本仍可单独回放");
});

test("回滚生成新版本而不是删历史", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const created = await store.create({ title: "V1", ops: CREATE_OPS });
  await store.appendOps(created.id, [{ version: "1.0", deleteSurface: { surfaceId: "workbench" } }], { label: "删掉" });
  const back = await store.revert(created.id, 1);

  assert.equal(back.currentVersion, 3, "回滚本身是第 3 版");
  assert.equal(back.versions.length, 3, "历史三版都在，没有删除");
  assert.deepEqual(opsOf(back), CREATE_OPS, "当前回放结果回到第 1 版");
  assert.equal(back.versions[2].label, "回到 v1");
});

test("幂等键重复追加不会生成新版本（离线同步重试用）", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const created = await store.create({ title: "V1", ops: CREATE_OPS });
  const once = await store.appendOps(created.id, [{ x: 1 }], { idempotencyKey: "op-42" });
  const twice = await store.appendOps(created.id, [{ x: 1 }], { idempotencyKey: "op-42" });
  assert.equal(once.currentVersion, 2);
  assert.equal(twice.currentVersion, 2, "同一幂等键只生效一次");
});

test("快照可选，没快照时回退到 ops 回放", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const plain = await store.create({ title: "无快照", ops: CREATE_OPS });
  assert.equal(snapshotOf(plain), null);

  const snapshot = { surfaceId: "workbench", catalogId: "bluecloud/workbench@1", components: [{ id: "root", component: "WorkbenchPage" }] };
  const withSnap = await store.create({ title: "有快照", ops: CREATE_OPS, snapshot });
  assert.deepEqual(snapshotOf(withSnap), snapshot, "有快照时打开可跳过回放");
});

test("脏数据 / 版本升级不把半截 Artifact 交出去", async () => {
  const storage = memoryStorage();
  storage.setItem("bluecloud.artifacts.v1", JSON.stringify({ schemaVersion: 999, artifacts: [{ id: "x" }] }));
  const store = new LocalArtifactStore(storage);
  assert.deepEqual(await store.list(), [], "不认识的数据版本当空，不拿脏数据渲染");
  assert.equal(await store.get("x"), null);
});

test("重复 id 直接报错，不静默覆盖已有版本", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  await store.create({ id: "fixed", title: "V1", ops: CREATE_OPS });
  await assert.rejects(() => store.create({ id: "fixed", title: "V2", ops: CREATE_OPS }), /already exists/);
});
