import test from "node:test";
import assert from "node:assert/strict";
import { clearModelAccess, clearDemoModelAccess, currentModelRequest, currentDemoModelRequest, hasValidModelAccess, hasDemoModelAccess, ensureDemoModelRequest, ensureDemoModelResult, finishGoogleLogin } from "./model-store.ts";

// Node 里没有 window / localStorage：持久化读取回退为空，凭证只在内存里流转。
// 覆盖点：无凭证不发请求、失败不冒充成功、成功会写入内存凭证并默认 DeepSeek、
// expiresAt 缺失/损坏/过期一律拒绝、取消（abort）不落凭证。

function mockFetchOnce(body, status = 200) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ account: { id: "test" }, ...body }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  return () => { globalThis.fetch = originalFetch; };
}

test("无凭证时不允许发请求", () => {
  clearModelAccess();
  assert.equal(hasValidModelAccess(), false);
  assert.equal(currentModelRequest(), null);
});

test("解锁走真实请求：没有服务端时明确报网络异常，不冒充成功", async () => {
  const result = await finishGoogleLogin("123456");
  assert.equal(result.ok, false);
  assert.equal(result.error, "谷歌授权失败或已过期，请重新登录");
  assert.equal(hasValidModelAccess(), false);
});

test("解锁成功会写入内存凭证，currentModelRequest 默认 DeepSeek", async () => {
  const restore = mockFetchOnce({ token: "t", expiresAt: Date.now() + 60_000 });
  try {
    const result = await finishGoogleLogin("123456");
    assert.equal(result.ok, true);
    assert.equal(hasValidModelAccess(), true);
    assert.deepEqual(currentModelRequest(), { model: "deepseek", token: "t" });
  } finally {
    restore();
  }
  clearModelAccess();
});

test("expiresAt 缺失 / 损坏 / 过期都拒绝，不落凭证", async () => {
  for (const bad of [undefined, null, "abc", NaN, Infinity, Date.now() - 1000, 0]) {
    clearModelAccess();
    const restore = mockFetchOnce({ token: "t", expiresAt: bad });
    try {
      const result = await finishGoogleLogin("123456");
      assert.equal(result.ok, false, `expiresAt=${String(bad)} 应被拒绝`);
      assert.equal(hasValidModelAccess(), false);
    } finally {
      restore();
    }
  }
});

test("验证中取消（abort）：不返回成功、不落凭证", async () => {
  clearModelAccess();
  const controller = new AbortController();
  controller.abort();
  const result = await finishGoogleLogin("123456", { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.error, "已取消");
  assert.equal(hasValidModelAccess(), false);
});

test("验证取消后即使服务端迟到成功，也不保存凭证", async () => {
  clearModelAccess();
  const controller = new AbortController();
  let respond;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(resolve => { respond = resolve; });
  try {
    const pending = finishGoogleLogin("123456", { signal: controller.signal });
    controller.abort();
    respond(new Response(JSON.stringify({ token: "late", expiresAt: Date.now() + 60_000 })));
    assert.equal((await pending).ok, false);
    assert.equal(hasValidModelAccess(), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── 演示凭证（/api/model/demo，只允许智谱） ──

test("演示模式：无缓存时请求 /api/model/demo 换取智谱凭证", async () => {
  clearDemoModelAccess();
  const restore = mockFetchOnce({ token: "demo-t", expiresAt: Date.now() + 60_000, scope: "demo" });
  try {
    assert.equal(hasDemoModelAccess(), false);
    const result = await ensureDemoModelRequest();
    assert.deepEqual(result, { model: "zhipu", token: "demo-t" });
    assert.equal(hasDemoModelAccess(), true);
    assert.deepEqual(currentDemoModelRequest(), { model: "zhipu", token: "demo-t" });
  } finally {
    restore();
    clearDemoModelAccess();
  }
});

test("演示凭证命中缓存时不再重复请求", async () => {
  clearDemoModelAccess();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ token: "demo-t2", expiresAt: Date.now() + 60_000 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    await ensureDemoModelRequest();
    await ensureDemoModelRequest();
    assert.equal(fetchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    clearDemoModelAccess();
  }
});

test("演示凭证：服务端失败 / 未配置 / 过期都返回 null，不落 fallback", async () => {
  clearDemoModelAccess();
  const cases = [
    { body: { ok: false, error: "未配置" }, status: 500 },
    { body: { ok: true }, status: 200 },
    { body: { token: "t", expiresAt: Date.now() - 1 }, status: 200 },
  ];
  for (const { body, status } of cases) {
    const restore = mockFetchOnce(body, status);
    try {
      assert.equal(await ensureDemoModelRequest(), null, JSON.stringify({ account: { id: "test" }, ...body }));
      assert.equal(hasDemoModelAccess(), false);
    } finally {
      restore();
      clearDemoModelAccess();
    }
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network"); };
  try {
    assert.equal(await ensureDemoModelRequest(), null);
    assert.equal(hasDemoModelAccess(), false);
  } finally {
    globalThis.fetch = originalFetch;
    clearDemoModelAccess();
  }
});

test("演示凭证失败时把服务端原因原样带回去，不再只剩一句「暂时不可用」", async () => {
  clearDemoModelAccess();
  const cases = [
    { status: 500, error: "服务端未配置模型签名密钥，演示模式暂时不可用（生成方式：openssl rand -base64 32）" },
    { status: 429, error: "尝试次数过多，请 30 秒后再试" },
  ];
  for (const { status, error } of cases) {
    const restore = mockFetchOnce({ ok: false, error }, status);
    try {
      assert.deepEqual(await ensureDemoModelResult(), { error }, error);
      assert.equal(hasDemoModelAccess(), false);
    } finally {
      restore();
      clearDemoModelAccess();
    }
  }
});

test("演示凭证网络不通时给出可读原因，而不是空结果", async () => {
  clearDemoModelAccess();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network"); };
  try {
    assert.deepEqual(await ensureDemoModelResult(), { error: "网络异常，未连上服务端" });
    assert.equal(hasDemoModelAccess(), false);
  } finally {
    globalThis.fetch = originalFetch;
    clearDemoModelAccess();
  }
});

test("演示凭证成功时返回请求本身，不带 error 字段", async () => {
  clearDemoModelAccess();
  const restore = mockFetchOnce({ token: "demo-ok", expiresAt: Date.now() + 60_000, scope: "demo" });
  try {
    assert.deepEqual(await ensureDemoModelResult(), { request: { model: "zhipu", token: "demo-ok" } });
  } finally {
    restore();
    clearDemoModelAccess();
  }
});

test("演示凭证与完整凭证互不影响、互不混用", async () => {
  clearModelAccess();
  clearDemoModelAccess();
  const restoreFull = mockFetchOnce({ token: "full-t", expiresAt: Date.now() + 60_000 });
  try {
    await finishGoogleLogin("123456");
  } finally {
    restoreFull();
  }
  const restoreDemo = mockFetchOnce({ token: "demo-t", expiresAt: Date.now() + 60_000, scope: "demo" });
  try {
    await ensureDemoModelRequest();
  } finally {
    restoreDemo();
  }
  assert.deepEqual(currentModelRequest(), { model: "deepseek", token: "full-t" });
  assert.deepEqual(currentDemoModelRequest(), { model: "zhipu", token: "demo-t" });
  clearModelAccess();
  clearDemoModelAccess();
});
