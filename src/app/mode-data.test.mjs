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
