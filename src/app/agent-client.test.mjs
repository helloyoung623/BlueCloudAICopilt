import assert from "node:assert/strict";
import { test } from "node:test";
import { streamChat, resumeChat, checkApprovalStatus } from "./agent-client.ts";
import { clearDemoModelAccess } from "./model-store.ts";

const frames = [
  'event: run.start\ndata: {"runId":1}\n\n',
  'event: message.delta\ndata: {"text":"你好"}\n\n',
  'event: run.end\ndata: {"text":"你好","followUps":[]}\n\n',
].join("");

function fakeResponse(chunks) {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  };
}

test("streamChat sends only declared fields and forwards a normal event stream", async t => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return fakeResponse([frames]);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const events = [];
  const controller = new AbortController();
  await streamChat({
    messages: [{ role: "user", content: "你好" }],
    runId: 1,
    signal: controller.signal,
    automationRun: true,
    automationSeed: { title: "汇总", goal: "汇总邮件", cycle: "每天", time: "09:00", weekdays: [], monthDays: [] },
    onEvent: event => events.push(event),
  });

  assert.equal(request.url, "/api/chat");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.signal, controller.signal);
  const body = JSON.parse(request.init.body);
  assert.deepEqual(body.messages, [{ role: "user", content: "你好" }]);
  assert.equal(body.runId, 1);
  assert.equal(body.automationRun, true);
  assert.equal(body.automationSeed.title, "汇总");
  assert.deepEqual(Object.keys(body).sort(), ["automationRun", "automationSeed", "messages", "runId"]);

  assert.deepEqual(events.map(e => e.type), ["run.start", "message.delta", "run.end"]);
  assert.equal(events[1].data.text, "你好");
});

test("streamChat omits optional fields when they are not provided", async t => {
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return fakeResponse([frames]);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await streamChat({
    messages: [{ role: "user", content: "hi" }],
    runId: 2,
    signal: new AbortController().signal,
    onEvent: () => {},
  });
  assert.deepEqual(Object.keys(body).sort(), ["messages", "runId"]);
});

test("streamChat surfaces HTTP errors with the server detail", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: "服务暂不可用" }) });
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(
    streamChat({ messages: [], runId: 3, signal: new AbortController().signal, onEvent: () => {} }),
    /服务暂不可用/,
  );
});

test("streamChat propagates an aborted request", async t => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async () => { throw new DOMException("aborted", "AbortError"); };
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(
    streamChat({ messages: [], runId: 4, signal: controller.signal, onEvent: () => {} }),
    error => error.name === "AbortError",
  );
});

test("streamChat reports a truncated response instead of silently completing", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse(['event: run.start\ndata: {"runId":5}\n\n']);
  t.after(() => { globalThis.fetch = originalFetch; });
  await assert.rejects(
    streamChat({ messages: [], runId: 5, signal: new AbortController().signal, onEvent: () => {} }),
    /连接中断.*未完成/,
  );
});

test("streamChat explains a network failure during response reading", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    body: new ReadableStream({ start(controller) { controller.error(new TypeError("network error")); } }),
  });
  t.after(() => { globalThis.fetch = originalFetch; });
  await assert.rejects(
    streamChat({ messages: [], runId: 6, signal: new AbortController().signal, onEvent: () => {} }),
    /连接中断.*未完成/,
  );
});

test("streamChat preserves a completed body when follow-ups never arrive", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse([
    'event: message.delta\ndata: {"text":"已完成的正文"}\n\n',
    'event: answer.end\ndata: {}\n\n',
  ]);
  t.after(() => { globalThis.fetch = originalFetch; });
  const events = [];
  await streamChat({ messages: [], runId: 7, signal: new AbortController().signal, onEvent: event => events.push(event) });
  assert.deepEqual(events.map(event => event.type), ["message.delta", "answer.end"]);
});

test("streamChat explains an initial connection failure without automatic retry", async t => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new TypeError("Failed to fetch"); };
  t.after(() => { globalThis.fetch = originalFetch; });
  await assert.rejects(
    streamChat({ messages: [], runId: 8, signal: new AbortController().signal, onEvent: () => {} }),
    /无法连接服务.*未完成/,
  );
  assert.equal(calls, 1);
});

test("演示凭证被服务端拒绝时刷新凭证并只重试一次", async t => {
  clearDemoModelAccess();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url === "/api/model/demo") return Response.json({ token: "new-demo", expiresAt: Date.now() + 60000 });
    return calls.filter(call => call.url === "/api/chat").length === 1
      ? Response.json({ error: "凭证失效" }, { status: 403 })
      : fakeResponse([frames]);
  };
  t.after(() => { globalThis.fetch = originalFetch; clearDemoModelAccess(); });
  await streamChat({
    messages: [{ role: "user", content: "你好" }],
    runId: 1,
    signal: new AbortController().signal,
    model: "zhipu",
    modelToken: "old-demo",
    demoMode: true,
    onEvent: () => {},
  });
  assert.deepEqual(calls.map(call => call.url), ["/api/chat", "/api/model/demo", "/api/chat"]);
  assert.equal(calls[2].body.modelToken, "new-demo");
});

// ---- 刷新只读核验客户端：HTTP 状态 / 响应结构 / 审批 ID 校验 ---------------

test("checkApprovalStatus 只发 GET 并透传 signal 与 URL 编码，合法响应原样返回", async t => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const tid = "thread/with space";
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return Response.json({ status: "pending", threadId: tid, approvalId: "a 1", targetName: "稿.txt" });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const controller = new AbortController();
  const result = await checkApprovalStatus({ threadId: tid, approvalId: "a 1", signal: controller.signal });
  assert.equal(result.status, "pending");
  assert.equal(result.targetName, "稿.txt");
  assert.equal(
    requests[0].url,
    `/api/approval-status?threadId=${encodeURIComponent(tid)}&approvalId=${encodeURIComponent("a 1")}`,
  );
  assert.equal(requests[0].init.signal, controller.signal);
  assert.equal(requests[0].init.method, undefined, "只读核验不得带写方法");
});

test("checkApprovalStatus 拒绝非 2xx，即使响应体谎称 pending", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { status: "pending", threadId: "t-1", approvalId: "a-1", targetName: "伪稿.txt" },
    { status: 500 },
  );
  t.after(() => { globalThis.fetch = originalFetch; });
  await assert.rejects(
    checkApprovalStatus({ threadId: "t-1", approvalId: "a-1" }),
    error => error instanceof Error && /HTTP 500/.test(error.message),
    "非 2xx 响应不能仅凭 JSON 中的 pending 恢复按钮",
  );
});

test("checkApprovalStatus 拒绝非法 JSON、非对象响应与未知状态", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const cases = [
    { name: "JSON 解析失败", response: { ok: true, status: 200, json: async () => { throw new SyntaxError("bad json"); } } },
    { name: "数组响应", response: Response.json([{ status: "pending" }]) },
    { name: "空响应", response: Response.json({}) },
    { name: "未知状态", response: Response.json({ status: "approved", threadId: "t-1", approvalId: "a-1" }) },
    { name: "非字符串状态", response: Response.json({ status: 1, threadId: "t-1", approvalId: "a-1" }) },
  ];
  for (const item of cases) {
    globalThis.fetch = async () => item.response;
    await assert.rejects(
      checkApprovalStatus({ threadId: "t-1", approvalId: "a-1" }),
      Error,
      `${item.name} 必须被拒绝`,
    );
  }
});

test("checkApprovalStatus 严格校验审批 ID 与 threadId 回显", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const cases = [
    { name: "审批 ID 不匹配", body: { status: "pending", threadId: "t-1", approvalId: "other-approval" } },
    { name: "threadId 不匹配", body: { status: "pending", threadId: "t-other", approvalId: "a-1" } },
    { name: "缺少审批 ID", body: { status: "pending", threadId: "t-1" } },
    { name: "缺少 threadId", body: { status: "consumed", approvalId: "a-1", outcome: "executed" } },
  ];
  for (const item of cases) {
    globalThis.fetch = async () => Response.json(item.body);
    await assert.rejects(
      checkApprovalStatus({ threadId: "t-1", approvalId: "a-1" }),
      /不匹配|非法|结构/,
      `${item.name} 不得当成合法核验结果`,
    );
  }
});

test("checkApprovalStatus 校验 consumed 的 outcome 与 outcome 字段合法性", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const invalid = [
    { status: "consumed", threadId: "t-1", approvalId: "a-1" },
    { status: "consumed", threadId: "t-1", approvalId: "a-1", outcome: "done" },
    { status: "pending", threadId: "t-1", approvalId: "a-1", outcome: "done" },
  ];
  for (const body of invalid) {
    globalThis.fetch = async () => Response.json(body);
    await assert.rejects(checkApprovalStatus({ threadId: "t-1", approvalId: "a-1" }), Error);
  }
  const valid = [
    { status: "consumed", threadId: "t-1", approvalId: "a-1", outcome: "executed" },
    { status: "consumed", threadId: "t-1", approvalId: "a-1", outcome: "not_executed" },
    { status: "consumed", threadId: "t-1", approvalId: "a-1", outcome: "unknown" },
    { status: "expired", threadId: "t-1", approvalId: "a-1", outcome: "not_executed" },
    { status: "in_progress", threadId: "t-1", approvalId: "a-1" },
    // submitted：决定已提交、同批工具尚未执行；允许无 outcome，绝不能被当成未知状态拒绝。
    { status: "submitted", threadId: "t-1", approvalId: "a-1", code: "APPROVAL_DECISION_SUBMITTED" },
    { status: "unavailable", threadId: "t-1", approvalId: "a-1", code: "APPROVAL_RUNTIME_NOT_FOUND" },
  ];
  for (const body of valid) {
    globalThis.fetch = async () => Response.json(body);
    const result = await checkApprovalStatus({ threadId: "t-1", approvalId: "a-1" });
    assert.equal(result.status, body.status);
  }
});


test("审批恢复收到了 answer.end 后异常断流，仍按原有未知失败路径处理", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let sent = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull(controller) {
      if (sent) controller.error(new TypeError("network disconnected"));
      else {
        sent = true;
        controller.enqueue(new TextEncoder().encode('event: answer.end\ndata: {}\n\n'));
      }
    },
  }));
  const events = [];
  await assert.rejects(resumeChat({
    threadId: "thread", approvalId: "approval", decision: "approve", scope: "once",
    signal: new AbortController().signal, onEvent: event => events.push(event),
  }), /连接中断.*未完成/);
  assert.deepEqual(events.map(e => e.type), ["answer.end"]);
});
