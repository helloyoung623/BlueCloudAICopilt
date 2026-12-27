import test from "node:test";
import assert from "node:assert/strict";

// 演示模式不落盘：带 bluecloud.demo. 前缀的键读写走内存，绝不进 localStorage；
// 真实模式的键照常落 localStorage。重新进入演示模式清空内存，回到初始 mock。
//
// mode-data.ts 模块加载时会读 wb:demo-mode 初始化模式，所以先装好 window/localStorage
// 再动态 import；各用例之间用 ?q= 查询串拿到全新模块实例，隔离模块级内存表。

function makeStorage() {
  const map = new Map();
  return {
    map,
    get length() { return map.size; },
    key(index) { return Array.from(map.keys())[index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); },
  };
}

async function loadModeData(storage) {
  globalThis.window = { localStorage: storage };
  return import(`./mode-data.ts?case=${Math.random().toString(36).slice(2)}`);
}

test("演示模式的键只写内存，不落 localStorage", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const key = m.scopedKeyFor(true, "bluecloud.app.conversations");

  assert.equal(m.saveJSON(key, [{ id: 1 }]), true);
  assert.deepEqual(m.loadJSON(key), [{ id: 1 }]);
  // 内存里读得到，但 localStorage 里找不着。
  assert.equal(storage.getItem(key), null);
});

test("真实模式的键照常落 localStorage", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const key = m.scopedKeyFor(false, "bluecloud.app.conversations");

  assert.equal(m.saveJSON(key, { n: 2 }), true);
  assert.equal(storage.getItem(key), JSON.stringify({ n: 2 }));
  assert.deepEqual(m.loadJSON(key), { n: 2 });
});

test("removeJSON 演示键只删内存，不动 localStorage", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const key = m.scopedKeyFor(true, "bluecloud.app.projects");
  m.saveJSON(key, { a: 1 });
  m.removeJSON(key);
  assert.equal(m.loadJSON(key), null);
  assert.equal(storage.getItem(key), null);
});

test("重新进入演示模式清空内存，读回为 null（回到种子）", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const key = m.scopedKeyFor(true, "bluecloud.app.conversations");

  // 当前就是演示模式，写下一些「用户操作」。
  assert.equal(m.getDemoMode(), true);
  m.saveJSON(key, { edited: true });
  assert.deepEqual(m.loadJSON(key), { edited: true });

  // 切到真实模式（不清演示内存），再切回演示模式（清空）。
  m.setGlobalDemoMode(false);
  assert.equal(m.getDemoMode(), false);
  assert.deepEqual(m.loadJSON(key), { edited: true }, "退出演示不清内存，真实模式本就不读演示命名空间");

  m.setGlobalDemoMode(true);
  assert.equal(m.getDemoMode(), true);
  assert.equal(m.loadJSON(key), null, "重新进入演示模式后内存被清空，回到初始 mock");
});

test("modeStorage 按前缀分流：演示键走内存，真实键走 localStorage", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const demoKey = m.scopedKeyFor(true, "bluecloud.library.source-links.v1");
  const realKey = m.scopedKeyFor(false, "bluecloud.library.source-links.v1");

  m.modeStorage.setItem(demoKey, "demo-value");
  m.modeStorage.setItem(realKey, "real-value");
  assert.equal(storage.getItem(demoKey), null);
  assert.equal(storage.getItem(realKey), "real-value");
  assert.equal(m.modeStorage.getItem(demoKey), "demo-value");

  m.modeStorage.removeItem(demoKey);
  assert.equal(m.modeStorage.getItem(demoKey), null);
});

test("种子基线落盘、用户操作不落盘：刷新回退读到初始 mock", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const key = m.scopedKeyFor(true, "bluecloud.app.conversations");

  // 种子注入：基线写进 localStorage。
  assert.equal(m.saveDemoSeed(key, [{ id: 1, title: "初始 mock" }]), true);
  assert.equal(storage.getItem(key), JSON.stringify([{ id: 1, title: "初始 mock" }]));

  // 用户操作：只写内存，不覆盖基线。
  m.saveJSON(key, [{ id: 2, title: "用户新建" }]);
  assert.deepEqual(m.loadJSON(key), [{ id: 2, title: "用户新建" }], "当前页面读到用户操作结果");
  assert.equal(storage.getItem(key), JSON.stringify([{ id: 1, title: "初始 mock" }]), "用户操作不覆盖基线");

  // 模拟刷新：内存清空后回退读 localStorage 基线 → 回到初始 mock。
  m.setGlobalDemoMode(false);
  m.setGlobalDemoMode(true);
  assert.deepEqual(m.loadJSON(key), [{ id: 1, title: "初始 mock" }], "重新进入演示回到初始 mock");
});

test("modeSeedStorage 种子写入落盘、普通 modeStorage 写入不落盘", async () => {
  const storage = makeStorage();
  const m = await loadModeData(storage);
  const seedKey = m.scopedKeyFor(true, "bluecloud.library.source-links.v1");
  const userKey = m.scopedKeyFor(true, "bluecloud.app.projects");

  m.modeSeedStorage.setItem(seedKey, "seed-value");
  m.modeStorage.setItem(userKey, "user-value");
  assert.equal(storage.getItem(seedKey), "seed-value", "种子写入落盘");
  assert.equal(storage.getItem(userKey), null, "用户写入不落盘");
});

test("旧版遗留的演示缓存加载时一次性清掉，真实模式数据保留", async () => {
  const storage = makeStorage();
  const oldDemoKey = "bluecloud.demo.bluecloud.app.conversations";
  const oldDemoVersion = "bluecloud.demo.bluecloud.app.demoSeedVersion";
  const realKey = "bluecloud.app.conversations";
  storage.setItem(oldDemoKey, JSON.stringify([{ id: 1, title: "旧版演示里改过的数据" }]));
  storage.setItem(oldDemoVersion, "10");
  storage.setItem(realKey, JSON.stringify([{ id: 9, title: "真实模式数据" }]));

  const m = await loadModeData(storage);
  assert.equal(storage.getItem(oldDemoKey), null, "旧演示缓存被清掉");
  assert.equal(storage.getItem(oldDemoVersion), null);
  assert.equal(storage.getItem(realKey), JSON.stringify([{ id: 9, title: "真实模式数据" }]), "真实模式数据不受影响");
  assert.equal(m.loadJSON(oldDemoKey), null, "旧数据不再被当作种子基线读出");
  assert.equal(storage.getItem("wb:demo-storage-epoch"), "memory-v1", "迁移标记已写下");
});

test("迁移标记写下后，新版写入的种子基线不会被再次清理", async () => {
  const storage = makeStorage();
  // 首次加载：完成旧缓存清理并写下迁移标记。
  await loadModeData(storage);
  // 新版写入种子基线。
  const first = await loadModeData(storage);
  const key = first.scopedKeyFor(true, "bluecloud.app.conversations");
  assert.equal(first.saveDemoSeed(key, [{ id: 1, title: "初始 mock" }]), true);

  // 模拟再次刷新：有迁移标记，基线保留，且能正常读出。
  const reloaded = await loadModeData(storage);
  assert.equal(storage.getItem(key), JSON.stringify([{ id: 1, title: "初始 mock" }]), "种子基线保留");
  assert.deepEqual(reloaded.loadJSON(key), [{ id: 1, title: "初始 mock" }]);
});

test("列表读失败或损坏时阻止空快照覆盖原记录，不影响其他分区", async () => {
  for (const raw of ["[", "{}", "null", "[]"]) {
    const storage = makeStorage();
    const m = await loadModeData(storage);
    const key = "bluecloud.app.conversations";
    storage.setItem(key, raw);
    if (raw === "[]") storage.getItem = () => { throw new Error("无法读取"); };
    assert.equal(m.loadStoredList(key), null);
    assert.equal(m.saveJSON(key, []), false);
    assert.equal(storage.map.get(key), raw);
    assert.equal(m.saveJSON("bluecloud.app.projects", []), true);
  }
});


test("内置演示确认种子绑定实际提问与账号；仅恢复完整原样的旧种子，不放宽一般旧回答", async () => {
  const m = await loadModeData(makeStorage());
  const { historyTurns } = await import("./chat/turn-context.mjs");
  const owner = "demo-test-owner";
  const [single, multiple] = m.createDemoIntentTasks(90, owner);
  for (const item of [single, multiple]) {
    const scope = { owner, demo: true, projectId: null, conversationId: item.id };
    const [prompt, answer] = item.messages;
    assert.ok(prompt.operationId);
    assert.equal(answer.replyToOperationId, prompt.operationId);
    assert.deepEqual(prompt.contextScope, scope);
    assert.deepEqual(answer.contextScope, scope);
    assert.deepEqual(historyTurns(item.messages, scope).map(turn => turn.content), [prompt.text, answer.text]);
    assert.deepEqual(historyTurns(item.messages, { ...scope, owner: "other" }), []);
    assert.deepEqual(historyTurns(item.messages, { ...scope, demo: false }), []);
    assert.deepEqual(historyTurns(item.messages, { ...scope, projectId: 1 }), []);
    assert.equal(m.restoreLegacyDemoIntentSeed(item, "other"), item, "已有可信归属绝不重新绑定到其他账号");

    const legacy = { ...item, messages: item.messages.map(({ contextScope, operationId, replyToOperationId, ...message }) => message) };
    assert.deepEqual(historyTurns(legacy.messages, scope).map(turn => turn.role), ["user"], "一般历史读取仍排除无关联的旧AI");
    const restored = m.restoreLegacyDemoIntentSeed(legacy, owner);
    assert.notEqual(restored, legacy);
    assert.deepEqual(historyTurns(restored.messages, scope).map(turn => turn.content), [prompt.text, answer.text]);
    assert.deepEqual(restored.messages.map(message => message.text), legacy.messages.map(message => message.text));
    assert.deepEqual(restored.messages[1].intentConfirmation, legacy.messages[1].intentConfirmation);
    const changed = [
      { ...legacy, projectId: 1 },
      { ...legacy, title: "用户的其他会话" },
      { ...legacy, messages: [legacy.messages[1]] },
      { ...legacy, messages: [{ ...legacy.messages[0], contextDetached: true }, legacy.messages[1]] },
      { ...legacy, messages: [legacy.messages[0], { ...legacy.messages[1], contextDetached: true }] },
      { ...legacy, messages: [{ ...legacy.messages[0], materialTurn: true }, legacy.messages[1]] },
      { ...legacy, messages: [legacy.messages[0], { ...legacy.messages[1], plainText: "PRIVATE_CANARY" }] },
      { ...legacy, messages: [legacy.messages[0], { ...legacy.messages[1], text: "PRIVATE_CANARY" }] },
      { ...legacy, messages: [legacy.messages[0], { ...legacy.messages[1], intentConfirmation: { ...legacy.messages[1].intentConfirmation, status: "completed" } }] },
    ];
    for (const candidate of changed) assert.equal(m.restoreLegacyDemoIntentSeed(candidate, owner), candidate);
  }
  // 各种子由调用者独立持有，不能因为后来的演示编辑修改静态模板。
  single.messages[1].intentConfirmation.questions[0].options.push("不属于原模板");
  assert.equal(m.createDemoIntentTasks(90, owner)[0].messages[1].intentConfirmation.questions[0].options.includes("不属于原模板"), false);
});
