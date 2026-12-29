import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickSidebarTask, clickText, sendMessage, sleep, startInRealMode, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

// 本文件只验证服务端审批/恢复状态机：夹具目标使用内容名称而非「文件/附件/PDF」或带扩展名的文件名，
// 避免被产品对明确文件删除请求的本地拒绝（见 file-deletion-refusal.test.mjs）提前拦截。
let app;
let browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

test("审批暂停后显示等待；批准经 /api/chat-resume 恢复，结果未知不允许重复提交", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-1", approvalId: "approval-browser-1", targetName: "预算草稿" } });
    assert.ok(await sendMessage(page, "删除预算草稿"));
    await waitForText(page, "允许删除「预算草稿」内容吗？", 15000);
    await waitForText(page, "等待审批", 10000);
    assert.ok(!(await chatText(page)).includes("任务已完成"), "审批暂停不能显示任务已完成");
    // 进入等待审批态后 ExecutionProcess 若仍提前 return，会触发 React error #300；
    // 旧代码在这里就已经有未捕获异常，页面崩溃、审批卡无法稳定出现。
    assert.deepEqual(errors, [], "进入等待审批态不应有 React/Hooks 异常");
    assert.ok(await page.$('[data-testid="deletion-approval-card"]'), "等待审批时应显示真实目标审批卡");
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-1", approvalId: "approval-browser-1", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "结果无法确认", outcome: "unknown", retryable: false } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "审批卡应提供「允许本次」按钮");
    await waitForText(page, "结果无法确认", 10000);
    assert.equal(mock.resumeCalls.length, 1, "批准应只请求一次恢复接口");
    assert.equal(mock.resumeCalls[0].body.threadId, "thread-browser-1");
    assert.equal(mock.resumeCalls[0].body.approvalId, "approval-browser-1");
    assert.equal(mock.resumeCalls[0].body.decision, "approve");
    assert.equal(mock.resumeCalls[0].body.scope, "once");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "结果未知不得重新显示可点击审批卡");
    // 模拟不确定结果，不触碰任何真实工具或数据。
    assert.deepEqual(errors, []);
    await sleep(200);
  });
});

// 允许本次：真实 tool.result 落地后才收尾，请求字段准确，不显示任务已完成的误报。
test("允许本次：tool.result 带审批结果落地后卡片消失、正文更新且无 Hooks 异常", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-ok", approvalId: "approval-browser-ok", targetName: "合同扫描件" } });
    assert.ok(await sendMessage(page, "删除合同扫描件"));
    await waitForText(page, "允许删除「合同扫描件」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-ok", approvalId: "approval-browser-ok", decision: "approve" } },
      { type: "tool.result", data: { callId: "c1", name: "debug_delete_note", label: "删除「合同扫描件」", ok: true, output: { noteId: "合同扫描件", deleted: true }, approvalId: "approval-browser-ok", approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "answer.start", data: {} },
      { type: "message.delta", data: { text: "已删除合同扫描件。" } },
      { type: "answer.end", data: {} },
      { type: "run.end", data: { text: "已删除合同扫描件。", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "审批卡应提供「允许本次」按钮");
    await waitForText(page, "已删除合同扫描件。", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.deepEqual(
      { threadId: mock.resumeCalls[0].body.threadId, approvalId: mock.resumeCalls[0].body.approvalId, decision: mock.resumeCalls[0].body.decision, scope: mock.resumeCalls[0].body.scope },
      { threadId: "thread-browser-ok", approvalId: "approval-browser-ok", decision: "approve", scope: "once" },
    );
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "操作结果落地后不应再有可提交审批卡");
    await waitForText(page, "用时 ", 10000);
    assert.deepEqual(errors, []);
  });
});

// 拒绝：decision=reject 原样上报，审批卡消失，不显示成功或任务完成。
test("拒绝：请求 decision=reject、不执行工具、审批卡消失且不显示完成", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-reject", approvalId: "approval-browser-reject", targetName: "临时稿" } });
    assert.ok(await sendMessage(page, "删除临时稿"));
    await waitForText(page, "允许删除「临时稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-reject", approvalId: "approval-browser-reject", decision: "reject" } },
      { type: "tool.result", data: { callId: "c1", name: "debug_delete_note", label: "删除「临时稿」", ok: false, output: { rejected: true }, approvalId: "approval-browser-reject", approvalDecision: "reject", approvalStatus: "rejected" } },
      { type: "answer.start", data: {} },
      { type: "message.delta", data: { text: "好的，已取消这次删除。" } },
      { type: "answer.end", data: {} },
      { type: "run.end", data: { text: "好的，已取消这次删除。", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "拒绝"), "审批卡应提供「拒绝」按钮");
    await waitForText(page, "好的，已取消这次删除。", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(mock.resumeCalls[0].body.decision, "reject");
    assert.equal(mock.resumeCalls[0].body.scope, "once");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "拒绝后不应再有可提交审批卡");
    await page.waitForSelector('[data-process-phase="closed"] button[aria-expanded="false"]');
    await page.click('[data-process-phase="closed"] button[aria-expanded="false"]');
    await page.waitForSelector('[data-tool-icon="react-cancel"] img');
    assert.equal(await page.$eval('[data-tool-icon="react-cancel"] img', img=>img.getAttribute("src")), "/assets/react-cancel.svg");

    assert.deepEqual(errors, []);
  });
});

// 批准但工具失败：outcome 依据事实，显示失败并禁止重试，不谎称成功。
test("工具失败：删除未执行不可重试，不显示成功", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-fail", approvalId: "approval-browser-fail", targetName: "草稿" } });
    assert.ok(await sendMessage(page, "删除草稿"));
    await waitForText(page, "允许删除「草稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-fail", approvalId: "approval-browser-fail", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "删除未执行", outcome: "not_executed", retryable: false } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "审批恢复失败，删除未执行且不可重试", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "失败终态不得重新显示可提交审批卡");
    assert.ok(!(await chatText(page)).includes("任务已完成"), "失败不能显示任务已完成");
    assert.deepEqual(errors, []);
  });
});

// 双击同一审批卡：客户端 submitting 守卫必须让它只发一次恢复请求。
test("双击允许本次：只发送一次恢复请求，不重复执行", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-dbl", approvalId: "approval-browser-dbl", targetName: "重复稿" } });
    assert.ok(await sendMessage(page, "删除重复稿"));
    await waitForText(page, "允许删除「重复稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-dbl", approvalId: "approval-browser-dbl", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "结果无法确认", outcome: "unknown", retryable: false } },
    ] });
    // 同一 JS tick 内两次 click，模拟真正的并发双击（不是间隔点击）。
    await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(b => (b.textContent || "").trim() === "允许本次" && b.offsetParent);
      button?.click();
      button?.click();
    });
    await waitForText(page, "结果无法确认", 10000);
    assert.equal(mock.resumeCalls.length, 1, "同一审批双击只应发送一次恢复请求");
    assert.deepEqual(errors, []);
  });
});

// 断流：只收到 run.resume 就 EOF，没有明确终态 → 按未知处理、禁止重试，不谎称成功。
test("断流未知：只有 run.resume 后连接结束，显示结果未知并禁止重试", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-eof", approvalId: "approval-browser-eof", targetName: "断流稿" } });
    assert.ok(await sendMessage(page, "删除断流稿"));
    await waitForText(page, "允许删除「断流稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-eof", approvalId: "approval-browser-eof", decision: "approve" } },
      // 没有 tool.result / run.end / run.error：连接直接结束。
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "删除结果未知，已禁止重试", 10000);
    assert.equal(mock.resumeCalls.length, 1, "断流后不得自动重试");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "未知结果不得重新显示可提交审批卡");
    assert.ok(!(await chatText(page)).includes("任务已完成"), "未知结果不能显示任务已完成");
    assert.deepEqual(errors, []);
  });
});

// 可重试前置失败：服务端明确 not_executed + retryable 时释放占位，按钮恢复且再次点击真的发出第二次请求。
test("可重试失败：恢复按钮后再次点击确实发送第二次恢复请求", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-retry", approvalId: "approval-browser-retry", targetName: "可重试稿" } });
    assert.ok(await sendMessage(page, "删除可重试稿"));
    await waitForText(page, "允许删除「可重试稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-retry", approvalId: "approval-browser-retry", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_PRECONDITION_FAILED", message: "前置条件未满足，删除未执行", outcome: "not_executed", retryable: true } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "前置条件未满足，删除未执行", 10000);
    assert.equal(mock.resumeCalls.length, 1, "第一次只应请求一次");
    // 明确可重试：审批卡与按钮必须回来，否则用户修复前置条件后无法重新提交。
    await page.waitForSelector('[data-testid="deletion-approval-card"]', { timeout: 8000 });
    assert.ok(await page.$('[data-testid="deletion-approval-card"]'), "可重试失败后审批卡应恢复");

    // 第二次：真正执行成功。
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-retry", approvalId: "approval-browser-retry", decision: "approve" } },
      { type: "tool.result", data: { callId: "c2", name: "debug_delete_note", label: "删除「可重试稿」", ok: true, output: { deleted: true }, approvalId: "approval-browser-retry", approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "answer.start", data: {} },
      { type: "message.delta", data: { text: "已删除可重试稿。" } },
      { type: "answer.end", data: {} },
      { type: "run.end", data: { text: "已删除可重试稿。", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "可重试失败后按钮应可再次点击");
    await waitForText(page, "已删除可重试稿。", 10000);
    assert.equal(mock.resumeCalls.length, 2, "修复前置条件后再次点击必须真的发出第二次恢复请求");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "成功后不应再有可提交审批卡");
    assert.deepEqual(errors, []);
  });
});

// 同批两个不同目标：第一项 tool.result 落地、第二项失败时，旧审批卡不能重新出现。
test("连续两目标：第二项失败后不复用或重现第一项审批", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-seq", approvalId: "approval-seq-1", targetName: "第一稿" } });
    assert.ok(await sendMessage(page, "删除第一稿 和第二稿"));
    await waitForText(page, "允许删除「第一稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-seq", approvalId: "approval-seq-1", decision: "approve" } },
      { type: "tool.result", data: { callId: "c1", name: "debug_delete_note", label: "删除「第一稿」", ok: true, output: { deleted: true }, approvalId: "approval-seq-1", approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "approval.required", data: { threadId: "thread-browser-seq", approvalId: "approval-seq-2", tool: "debug_delete_note", label: "删除「第二稿」", summary: "删除「第二稿」前需要您确认", targetName: "第二稿", risk: "dangerous" } },
      { type: "run.paused", data: { threadId: "thread-browser-seq", approvalId: "approval-seq-2" } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "允许删除「第二稿」内容吗？", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(mock.resumeCalls[0].body.approvalId, "approval-seq-1");

    // 第二项失败：旧的第一项不能重新出现为可提交卡。
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-seq", approvalId: "approval-seq-2", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "第二项删除未执行", outcome: "not_executed", retryable: false } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "应能为第二项审批");
    await waitForText(page, "第二项删除未执行", 10000);
    assert.equal(mock.resumeCalls.length, 2);
    assert.equal(mock.resumeCalls[1].body.approvalId, "approval-seq-2", "第二次请求必须用新的 approvalId");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "第二项失败后不应重现任何可提交审批卡");
    assert.ok(!(await chatText(page)).includes("允许删除「第一稿」内容吗？"), "旧审批文案不能重新出现");
    assert.deepEqual(errors, []);
  });
});

// 允许此对话：实际请求带 scope=conversation，且结果落地后卡片消失。
test("允许此对话：请求 scope=conversation 且后续收尾正确", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-scope", approvalId: "approval-scope-1", targetName: "整会话稿" } });
    assert.ok(await sendMessage(page, "删除整会话稿"));
    await waitForText(page, "允许删除「整会话稿」内容吗？", 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-scope", approvalId: "approval-scope-1", decision: "approve" } },
      { type: "tool.result", data: { callId: "c1", name: "debug_delete_note", label: "删除「整会话稿」", ok: true, output: { deleted: true }, approvalId: "approval-scope-1", approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "run.end", data: { text: "", followUps: [] } },
    ] });
    // 点开分段按钮菜单，选「允许此对话」。Radix 菜单需要真实指针事件，且菜单项是 role=menuitem。
    const box = await page.evaluate(() => {
      const trigger = [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "选择删除审批范围" && b.offsetParent);
      if (!trigger) return null;
      const r = trigger.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    assert.ok(box, "应能找到范围菜单触发器");
    await page.mouse.click(box.x, box.y);
    await page.waitForFunction(() => [...document.querySelectorAll("[role=menuitem]")].some(n => (n.textContent || "").trim() === "允许此对话"), { timeout: 8000 });
    assert.ok(await page.evaluate(() => {
      const item = [...document.querySelectorAll("[role=menuitem]")].find(n => (n.textContent || "").trim() === "允许此对话");
      if (!item) return false;
      item.click();
      return true;
    }), "应能选择允许此对话");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="deletion-approval-card"]').length === 0, { timeout: 8000 });
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(mock.resumeCalls[0].body.scope, "conversation", "允许此对话必须上报 scope=conversation");
    assert.equal(mock.resumeCalls[0].body.decision, "approve");
    assert.deepEqual(errors, []);
  });
});

// 错误分类保守：unknown 即使带 retryable=true 也不解锁；缺 outcome 的 HTTP 错误同样按 unknown 锁死。
test("保守分类：unknown 与缺 outcome 的错误都不恢复可提交按钮", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-conservative", approvalId: "approval-browser-conservative", targetName: "保守稿" } });
    assert.ok(await sendMessage(page, "删除保守稿"));
    await waitForText(page, "允许删除「保守稿」内容吗？", 15000);
    // SSE 路径：outcome=unknown 却带 retryable=true，也不能当成可重试。
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-browser-conservative", approvalId: "approval-browser-conservative", decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "结果无法确认（SSE）", outcome: "unknown", retryable: true } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "结果无法确认（SSE）", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "unknown 不得恢复可提交审批卡");
    // 即便 retryable=true，unknown 也必须锁死：不存在可再次提交的按钮。
    assert.equal(await clickText(page, "允许本次"), false, "unknown 终态不应存在可点击的批准按钮");
    assert.equal(mock.resumeCalls.length, 1, "unknown 终态不得发送第二次请求");
    assert.deepEqual(errors, []);
  });
});

test("保守分类：HTTP 错误缺 outcome 时按 unknown 处理，不恢复按钮", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "正在处理删除请求", approval: { threadId: "thread-browser-http", approvalId: "approval-browser-http", targetName: "网络稿" } });
    assert.ok(await sendMessage(page, "删除网络稿"));
    await waitForText(page, "允许删除「网络稿」内容吗？", 15000);
    mock.respondToNextResume({
      status: 502,
      error: { code: "BAD_GATEWAY", error: "网关错误，结果无法确认" }, // 刻意不给 outcome/retryable
    });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "网关错误，结果无法确认", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null, "缺 outcome 的 HTTP 错误不得恢复可提交审批卡");
    assert.ok((await chatText(page)).includes("删除结果未知"), "缺 outcome 的错误应展示为结果未知");
    assert.equal(await clickText(page, "允许本次"), false, "缺 outcome 的错误不应存在可点击的批准按钮");
    assert.equal(mock.resumeCalls.length, 1, "缺 outcome 的错误不得发送第二次请求");
    assert.deepEqual(errors, []);
  });
});

// ---- 刷新后的只读核验恢复 -------------------------------------------------
const APPROVAL_CARD = '[data-testid="deletion-approval-card"]';
const CHAT_TEXTAREA = 'textarea[placeholder="描述任务"]';

async function reloadAndWaitReady(page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(300);
}

// 输入框真实可用：存在可见的 textarea，且没有祖先用 opacity-0 / pointer-events-none 隐藏它
// （终态审批提示不得再占据底部输入区）。
const composerReady = (page) => page.evaluate(() => {
  const textareas = [...document.querySelectorAll('textarea[placeholder="描述任务"]')];
  const textarea = textareas.find(node => node.offsetParent && node.getBoundingClientRect().width > 0);
  if (!textarea) return false;
  for (let node = textarea; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
    if (Number(style.opacity) === 0) return false;
  }
  const rect = textarea.getBoundingClientRect();
  return rect.height > 0 && rect.width > 0;
});

const hasApprovalButtons = (page) => page.evaluate(() =>
  [...document.querySelectorAll("button")].some(button =>
    ["允许本次", "拒绝"].includes((button.textContent || "").trim()) && !!button.offsetParent));

const pendingBadgeCount = (page, title) => page.evaluate(taskTitle => {
  const taskLabel = [...document.querySelectorAll('[role="button"] *')].find(node =>
    node.children.length === 0 && node.textContent.trim() === taskTitle);
  const row = taskLabel?.closest('[role="button"]');
  if (!row) throw new Error(`未找到任务：${taskTitle}`);
  return [...row.querySelectorAll("*")].filter(node =>
    node.children.length === 0 && node.textContent.trim() === "待确认").length;
}, title);

test("刷新恢复：加载期间不显示审批卡，核验 pending 后恢复原 threadId/approvalId，且刷新不执行工具", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    // 真实模式：审批状态落盘、刷新可恢复，断言保持原样（演示模式已改为不落盘）。
    await startInRealMode(page);
    const original = { threadId: "thread-browser-refresh", approvalId: "approval-browser-refresh", targetName: "刷新稿" };
    mock.hold({ summary: "正在处理删除请求", approval: original });
    assert.ok(await sendMessage(page, "删除刷新稿"));
    await waitForText(page, "允许删除「刷新稿」内容吗？", 15000);
    assert.ok(await page.$(APPROVAL_CARD), "刷新前应有可提交审批卡");
    await sleep(400); // 等 pending 审批落进 localStorage

    // 把核验请求挂在服务端：这段时间页面只能显示"正在核验"，不能给按钮。
    mock.holdApprovalStatus();
    await reloadAndWaitReady(page);
    // 刷新后先落在任务列表（未选中会话）：此时绝不能冒出可点击审批卡。
    assert.equal(await page.$(APPROVAL_CARD), null, "刷新后加载期间不得显示可提交审批卡");
    assert.equal(mock.statusCalls.length, 1, "刷新应只发起一次只读核验");
    assert.deepEqual(
      { threadId: mock.statusCalls[0].threadId, approvalId: mock.statusCalls[0].approvalId },
      { threadId: original.threadId, approvalId: original.approvalId },
      "核验的必须是原审批",
    );
    assert.equal(mock.resumeCalls.length, 0, "刷新与核验都不应调用恢复接口");
    assert.equal(mock.calls.length, 1, "刷新不应重新发起聊天请求");

    // 进入原任务：核验仍在途，只显示核验状态，不给按钮。
    assert.ok(await clickSidebarTask(page, "删除刷新稿"), "刷新后应能进入原任务");
    await waitForText(page, "正在核验审批状态", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "核验期间不得显示可提交审批卡");
    assert.equal(await hasApprovalButtons(page), false, "核验期间不得有批准/拒绝按钮");
    assert.equal(await pendingBadgeCount(page, "删除刷新稿"), 0, "核验期间当前任务不应显示待确认标签");

    // 核验在途时切走再切回：仍不显示卡，也不重复发起核验。
    assert.ok(await clickText(page, "新任务"), "应能切到新任务");
    assert.ok(await clickSidebarTask(page, "删除刷新稿"), "应能切回原任务");
    await waitForText(page, "正在核验审批状态", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "切回后核验期间仍不得显示审批卡");
    assert.equal(mock.statusCalls.length, 1, "切任务/切回不应重复核验同一审批");

    // 服务端确认仍 pending：恢复的必须是同一条审批，且后续可正常批准。
    assert.equal(mock.releaseApprovalStatus({ status: "pending", ...original }), true);
    await page.waitForSelector(APPROVAL_CARD, { timeout: 10000 });
    assert.equal(await hasApprovalButtons(page), true, "核验为 pending 后应恢复可批准/拒绝的原审批卡");
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: original.threadId, approvalId: original.approvalId, decision: "approve" } },
      { type: "tool.result", data: { callId: "c-refresh", name: "debug_delete_note", label: "删除「刷新稿」", ok: true, output: { deleted: true }, approvalId: original.approvalId, approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "answer.start", data: {} },
      { type: "message.delta", data: { text: "已删除刷新稿。" } },
      { type: "answer.end", data: {} },
      { type: "run.end", data: { text: "已删除刷新稿。", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "核验恢复后的审批卡应可继续批准");
    await waitForText(page, "已删除刷新稿。", 10000);
    assert.equal(mock.resumeCalls.length, 1);
    assert.deepEqual(
      { threadId: mock.resumeCalls[0].body.threadId, approvalId: mock.resumeCalls[0].body.approvalId },
      { threadId: original.threadId, approvalId: original.approvalId },
      "恢复出来的卡片必须沿用原 threadId/approvalId",
    );
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

test("刷新核验终态：已处理/过期/执行中/记录丢失/网络失败都不返回可提交审批", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const cases = [
      { key: "done", result: { status: "consumed", outcome: "executed" }, text: "该审批已处理：删除操作已执行。" },
      { key: "expired", result: { status: "expired", outcome: "not_executed" }, text: "该审批已过期，未执行删除" },
      { key: "progress", result: { status: "in_progress" }, text: "该操作正在处理中，结果尚未确认，暂不能重复确认" },
      { key: "missing", result: { status: "unavailable", code: "APPROVAL_RUNTIME_NOT_FOUND" }, text: "原审批记录已丢失（服务可能已重启），无法确认删除是否已执行或正在进行，请不要直接重复删除" },
    ];
    let chatCalls = 0;
    for (const item of cases) {
      if (chatCalls > 0) assert.ok(await clickText(page, "新任务"), "每个场景应在新任务里重新发起删除");
      const approval = {
        threadId: `thread-browser-verify-${item.key}`,
        approvalId: `approval-browser-verify-${item.key}`,
        targetName: `核验-${item.key}`,
      };
      mock.hold({ summary: "正在处理删除请求", approval });
      assert.ok(await sendMessage(page, `删除${approval.targetName}`));
      chatCalls += 1;
      await waitForText(page, `允许删除「${approval.targetName}」内容吗？`, 15000);
      await sleep(400); // 等 pending 审批落盘，随后只做真实刷新，不改写 localStorage
      mock.setApprovalStatusFor(approval.approvalId, item.result);
      const callsOf = () => mock.statusCalls.filter(call => call.approvalId === approval.approvalId);
      const before = callsOf().length;
      await reloadAndWaitReady(page);
      assert.equal(await page.$(APPROVAL_CARD), null, `${item.key} 刷新加载期间不得显示审批卡`);
      assert.ok(await clickSidebarTask(page, `删除${approval.targetName}`), `${item.key} 刷新后应能进入原任务`);
      await waitForText(page, item.text, 10000);
      assert.equal(await page.$(APPROVAL_CARD), null, `${item.key} 不应显示审批卡`);
      assert.equal(await hasApprovalButtons(page), false, `${item.key} 不应提供批准/拒绝按钮`);
      assert.equal(await pendingBadgeCount(page, `删除${approval.targetName}`), 0, `${item.key} 不应显示待确认标签`);
      assert.equal(callsOf().length, before + 1, `${item.key} 应只核验一次`);
      assert.equal(callsOf().at(-1).threadId, approval.threadId);
      assert.equal(callsOf().at(-1).approvalId, approval.approvalId);
      assert.equal(mock.resumeCalls.length, 0, `${item.key} 不得调用恢复接口`);
      assert.equal(mock.calls.length, chatCalls, "刷新不应重新发起聊天请求");
      assert.equal(await composerReady(page), true, `${item.key} 终态提示不得挡住输入框`);
    }

    // 网络失败：明确"暂时无法确认"，提供重新查询，不能误判成过期；重新查询成功后恢复原卡。
    assert.ok(await clickText(page, "新任务"));
    const netApproval = { threadId: "thread-browser-verify-net", approvalId: "approval-browser-verify-net", targetName: "核验-网络失败" };
    mock.hold({ summary: "正在处理删除请求", approval: netApproval });
    assert.ok(await sendMessage(page, `删除${netApproval.targetName}`));
    chatCalls += 1;
    await waitForText(page, `允许删除「${netApproval.targetName}」内容吗？`, 15000);
    await sleep(400);
    mock.setApprovalStatusFor(netApproval.approvalId, { statusCode: 500, error: "暂时无法确认审批状态" });
    const callsOfNet = () => mock.statusCalls.filter(call => call.approvalId === netApproval.approvalId);
    await reloadAndWaitReady(page);
    assert.equal(await page.$(APPROVAL_CARD), null, "网络失败时刷新加载期间不得显示审批卡");
    assert.ok(await clickSidebarTask(page, `删除${netApproval.targetName}`), "网络失败后应能进入原任务");
    await waitForText(page, "暂时无法确认审批状态，请重新查询", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "网络失败不得显示审批卡");
    assert.equal(await hasApprovalButtons(page), false, "网络失败不得提供批准/拒绝按钮");
    assert.equal(mock.resumeCalls.length, 0, "网络失败不得调用恢复接口");
    mock.setApprovalStatusFor(netApproval.approvalId, { status: "pending" });
    assert.equal(await clickText(page, "重新查询"), true, "网络失败应提供重新查询");
    await page.waitForSelector(APPROVAL_CARD, { timeout: 10000 });
    assert.equal(callsOfNet().length, 2, "重新查询应再发一次只读核验");
    assert.equal(callsOfNet().at(-1).threadId, netApproval.threadId);
    assert.equal(callsOfNet().at(-1).approvalId, netApproval.approvalId);
    assert.equal(mock.resumeCalls.length, 0, "只读核验与重新查询都不得恢复执行");
    assert.equal(mock.calls.length, chatCalls, "刷新与重新查询不应重新发起聊天请求");
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// 连续真实刷新：in_progress 不会仅凭 localStorage 永久可信，服务端完成后再次刷新必须更新为准确终态；
// 同时验证终态/不确定状态不挡输入框、可继续聊天，但绝不重新提供原审批按钮或自动恢复执行。
test("连续刷新：in_progress→consumed/executed 更新，期间可聊天但不得重试原删除", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const approval = { threadId: "thread-browser-cont", approvalId: "approval-browser-cont", targetName: "连续刷新稿" };
    const title = `删除${approval.targetName}`;
    const callsOf = () => mock.statusCalls.filter(call => call.approvalId === approval.approvalId);
    mock.hold({ summary: "正在处理删除请求", approval });
    assert.ok(await sendMessage(page, title));
    await waitForText(page, `允许删除「${approval.targetName}」内容吗？`, 15000);
    await sleep(400);

    // 第一次刷新：服务端说还在执行中。
    mock.setApprovalStatusFor(approval.approvalId, { status: "in_progress" });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title), "刷新后应能进入原任务");
    await waitForText(page, "该操作正在处理中，结果尚未确认，暂不能重复确认", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "in_progress 不得显示可提交审批卡");
    assert.equal(await hasApprovalButtons(page), false, "in_progress 不得提供批准/拒绝按钮");
    assert.equal(callsOf().length, 1, "首次刷新应只核验一次");
    await sleep(600);
    assert.equal(callsOf().length, 1, "不得自动轮询核验状态");
    assert.equal(mock.resumeCalls.length, 0, "只读核验不得恢复执行");
    assert.equal(await composerReady(page), true, "执行中提示不得挡住输入框");

    // 允许聊天不等于允许重试原删除：新消息正常发出，但原审批不回来、不自动重发删除。
    mock.normal();
    assert.ok(await sendMessage(page, "先继续聊别的"));
    await waitForText(page, "已收到：先继续聊别的", 10000);
    assert.equal(mock.calls.length, 2, "执行中仍应能继续聊天");
    assert.equal(mock.resumeCalls.length, 0, "继续聊天不得触发原删除恢复");
    assert.equal(await page.$(APPROVAL_CARD), null, "聊天后仍不得提供原审批按钮");
    assert.equal(await hasApprovalButtons(page), false);
    assert.ok((await chatText(page)).includes("该操作正在处理中"), "历史审批提示应保留在消息流中");
    await sleep(350); // 让 in_progress 状态落盘

    // 服务端完成：第二次真实刷新（不改 localStorage）必须重新核验并更新终态。
    mock.setApprovalStatusFor(approval.approvalId, { status: "consumed", outcome: "executed" });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title), "再次刷新后应能进入原任务");
    await waitForText(page, "该审批已处理：删除操作已执行。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "已处理终态不得重新显示审批卡");
    assert.equal(await hasApprovalButtons(page), false);
    assert.equal(callsOf().length, 2, "再次刷新应对同一条审批重新核验一次");
    assert.equal(mock.resumeCalls.length, 0, "刷新核验不得调用恢复接口");
    assert.equal(mock.calls.length, 2, "刷新不应重新发起聊天");
    assert.equal(await composerReady(page), true, "已处理提示不得挡住输入框");
    await sleep(350); // 让 consumed+executed 终态落盘

    // 已明确 executed 的终态再次刷新：提示保留、仍无按钮，且不再重复查询。
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title));
    await waitForText(page, "该审批已处理：删除操作已执行。", 10000);
    assert.equal(callsOf().length, 2, "明确 executed 的终态无需重复核验");
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.equal(await hasApprovalButtons(page), false);
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// verify_failed 只是暂时无法确认，不能因写进 localStorage 就永久可信：再次刷新应重新核验并恢复原审批。
test("核验失败后连续刷新：verify_failed 再次刷新重新核验并恢复原审批卡", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const approval = { threadId: "thread-browser-retryverify", approvalId: "approval-browser-retryverify", targetName: "重试核验稿" };
    const title = `删除${approval.targetName}`;
    const callsOf = () => mock.statusCalls.filter(call => call.approvalId === approval.approvalId);
    mock.hold({ summary: "正在处理删除请求", approval });
    assert.ok(await sendMessage(page, title));
    await waitForText(page, `允许删除「${approval.targetName}」内容吗？`, 15000);
    await sleep(400);

    mock.setApprovalStatusFor(approval.approvalId, { statusCode: 500, error: "暂时无法确认审批状态" });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title));
    await waitForText(page, "暂时无法确认审批状态，请重新查询", 10000);
    assert.equal(callsOf().length, 1);
    assert.equal(await page.$(APPROVAL_CARD), null, "核验失败不得显示审批卡");
    assert.equal(await hasApprovalButtons(page), false, "核验失败不得提供批准/拒绝按钮");
    assert.equal(await composerReady(page), true, "核验失败提示不得挡住输入框");
    await sleep(350); // 让 verify_failed 状态落盘，验证它不会被永久当成可信结论

    // 第二次真实刷新：服务端确认仍 pending，恢复原 threadId/approvalId 的审批。
    mock.setApprovalStatusFor(approval.approvalId, { status: "pending" });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title));
    await page.waitForSelector(APPROVAL_CARD, { timeout: 10000 });
    assert.equal(callsOf().length, 2, "verify_failed 后刷新应重新核验");
    assert.equal(callsOf().at(-1).threadId, approval.threadId);
    assert.equal(callsOf().at(-1).approvalId, approval.approvalId);
    assert.equal(mock.resumeCalls.length, 0, "核验恢复卡片不得自动恢复执行");
    assert.equal(await hasApprovalButtons(page), true, "确认仍 pending 后才恢复可操作的原审批");

    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: approval.threadId, approvalId: approval.approvalId, decision: "approve" } },
      { type: "tool.result", data: { callId: "c-retryverify", name: "debug_delete_note", label: `删除「${approval.targetName}」`, ok: true, output: { deleted: true }, approvalId: approval.approvalId, approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "run.end", data: { text: "", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="deletion-approval-card"]').length === 0, { timeout: 10000 });
    assert.equal(mock.resumeCalls.length, 1);
    assert.deepEqual(
      { threadId: mock.resumeCalls[0].body.threadId, approvalId: mock.resumeCalls[0].body.approvalId, decision: mock.resumeCalls[0].body.decision },
      { threadId: approval.threadId, approvalId: approval.approvalId, decision: "approve" },
      "恢复的必须仍是原 threadId/approvalId",
    );
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// 终态提示不挡输入框：unavailable/unavailable 提示留在原消息位置，可以继续聊天，旧审批不重现、不遮挡新消息。
test("终态不挡输入框：unavailable 安全提示并继续聊天，历史提示留在原消息位置", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const approval = { threadId: "thread-browser-unavailable", approvalId: "approval-browser-unavailable", targetName: "记录丢失稿" };
    const title = `删除${approval.targetName}`;
    mock.hold({ summary: "正在处理删除请求", approval });
    assert.ok(await sendMessage(page, title));
    await waitForText(page, `允许删除「${approval.targetName}」内容吗？`, 15000);
    await sleep(400);
    mock.setApprovalStatusFor(approval.approvalId, { status: "unavailable", code: "APPROVAL_RUNTIME_NOT_FOUND" });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, title));
    await waitForText(page, "原审批记录已丢失（服务可能已重启），无法确认删除是否已执行或正在进行，请不要直接重复删除", 10000);
    const noticeText = await page.$eval('[data-testid="approval-verification-status"]', node => node.textContent || "");
    assert.ok(!noticeText.includes("重新发起删除") && !noticeText.includes("请重新发起"), "记录丢失不得提示用户直接重新发起删除");
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.equal(await hasApprovalButtons(page), false);
    assert.equal(await composerReady(page), true, "unavailable 提示不得隐藏或禁用输入框");
    assert.equal(mock.resumeCalls.length, 0, "记录丢失时不得自动恢复或重发删除");

    // 继续聊天：消息正常发送，不被历史提示遮挡，原审批按钮不出现。
    mock.normal();
    assert.ok(await sendMessage(page, "换个话题继续聊"));
    await waitForText(page, "已收到：换个话题继续聊", 10000);
    assert.equal(mock.calls.length, 2);
    assert.equal(mock.resumeCalls.length, 0, "继续聊天不得恢复原删除");
    assert.ok((await chatText(page)).includes("原审批记录已丢失"), "历史审批提示应继续保留");
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.equal(await hasApprovalButtons(page), false, "允许聊天不等于重新提供原审批按钮");
    const layout = await page.evaluate(() => {
      const notice = document.querySelector('[data-testid="approval-verification-status"]');
      const scroll = document.querySelector("[data-chat-scroll]");
      if (!notice || !scroll) return null;
      const rows = [...document.querySelectorAll("[data-message-index]")];
      const noticeRow = notice.closest("[data-message-index]");
      const lastRow = rows.at(-1);
      const noticeStyle = getComputedStyle(notice);
      return {
        inScroll: scroll.contains(notice),
        noticeIndex: noticeRow ? Number(noticeRow.getAttribute("data-message-index")) : null,
        lastIndex: lastRow ? Number(lastRow.getAttribute("data-message-index")) : null,
        position: noticeStyle.position,
      };
    });
    assert.ok(layout, "应能定位状态提示与消息流");
    assert.equal(layout.inScroll, true, "状态提示必须在消息滚动流内，而不是绝对定位覆盖底部输入区");
    assert.notEqual(layout.position, "absolute");
    assert.notEqual(layout.position, "fixed");
    assert.ok(layout.noticeIndex !== null && layout.lastIndex !== null && layout.noticeIndex < layout.lastIndex, "历史审批提示留在原审批消息位置，不扫描旧提示遮挡后续新消息");
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// 同批第二项等待：第一项恢复后只出现第二项审批（没有工具结果），第一项显示"决定已提交、等待同批、
// 删除尚未执行"的提示，不复活旧卡、不显示"正在删除/任务已完成"，也不自动重发任何删除。
test("同批等待第二项：第一项显示已提交等待同批、旧卡不复活、不自动重发删除", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const alpha = { threadId: "thread-browser-submit", approvalId: "approval-submit-alpha", targetName: "同批甲" };
    const beta = { threadId: "thread-browser-submit", approvalId: "approval-submit-beta", targetName: "同批乙" };
    mock.hold({ summary: "正在处理删除请求", approval: alpha });
    assert.ok(await sendMessage(page, `删除${alpha.targetName}和${beta.targetName}`));
    await waitForText(page, `允许删除「${alpha.targetName}」内容吗？`, 15000);

    // 批准 alpha：服务端只下发 run.resume + 下一项 approval.required(beta) + run.paused，
    // 此刻 alpha 的工具尚未执行（同批要收齐决定才进 tools 节点）。
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: alpha.threadId, approvalId: alpha.approvalId, decision: "approve" } },
      { type: "approval.required", data: { threadId: beta.threadId, approvalId: beta.approvalId, tool: "debug_delete_note", label: `删除「${beta.targetName}」`, summary: `删除「${beta.targetName}」前需要您确认`, targetName: beta.targetName, risk: "dangerous" } },
      { type: "run.paused", data: { threadId: beta.threadId, approvalId: beta.approvalId } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "应能为第一项审批");
    // 第二项审批卡出现；第一项应显示"决定已提交、等待同批"的内联提示。
    await waitForText(page, `允许删除「${beta.targetName}」内容吗？`, 10000);
    await waitForText(page, "您的决定已提交，正在等待同批其他操作确认后统一执行，删除尚未执行", 10000);
    const chatAfterFirst = await chatText(page);
    assert.ok(!chatAfterFirst.includes("任务已完成"), "等待第二项时不得显示任务已完成");
    assert.ok(!chatAfterFirst.includes("删除操作已执行"), "等待第二项时不得谎称第一项已删除");
    assert.equal(mock.resumeCalls.length, 1, "批准第一项只应发一次恢复请求");
    // 当前只显示第二项的可提交卡；第一项不能复活成可点按钮。
    assert.equal(await hasApprovalButtons(page), true, "第二项应提供批准/拒绝按钮");
    // 有待确认任务时输入框按已确认 UI 隐藏（不占位、不自动发送），这不是缺陷。
    assert.equal(await composerReady(page), false, "待第二项确认期间输入框应被审批流程占用");

    // 刷新核验：alpha 返回 submitted（不复活旧卡、不重发删除），beta 仍 pending（恢复其审批卡）。
    await sleep(400);
    mock.setApprovalStatusFor(alpha.approvalId, { status: "submitted", code: "APPROVAL_DECISION_SUBMITTED" });
    mock.setApprovalStatusFor(beta.approvalId, { status: "pending", ...beta });
    await reloadAndWaitReady(page);
    assert.ok(await clickSidebarTask(page, `删除${alpha.targetName}和${beta.targetName}`), "刷新后应能进入原任务");
    await waitForText(page, "您的决定已提交，正在等待同批其他操作确认后统一执行，删除尚未执行", 10000);
    // 恢复出来的是仍待审批的 beta 卡，不是已提交的 alpha；alpha 不复活、不提供按钮。
    await page.waitForSelector(APPROVAL_CARD, { timeout: 10000 });
    await waitForText(page, `允许删除「${beta.targetName}」内容吗？`, 10000);
    assert.ok(!(await chatText(page)).includes(`允许删除「${alpha.targetName}」内容吗？`), "已提交的 alpha 不得复活成可审批卡");
    assert.equal(mock.resumeCalls.length, 1, "刷新核验不得触发恢复请求");
    assert.equal(mock.calls.length, 1, "刷新核验不得重新发起聊天");

    // beta 最终批准执行成功；alpha 不二次执行，整批只有一次新的恢复请求。
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: beta.threadId, approvalId: beta.approvalId, decision: "approve" } },
      { type: "tool.result", data: { callId: "cb", name: "debug_delete_note", label: `删除「${beta.targetName}」`, ok: true, output: { deleted: true }, approvalId: beta.approvalId, approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "run.end", data: { text: "", followUps: [] } },
    ] });
    assert.ok(await clickText(page, "允许本次"), "应能为第二项审批");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="deletion-approval-card"]').length === 0, { timeout: 10000 });
    assert.equal(mock.resumeCalls.length, 2, "同批两次审批各一次恢复请求");
    assert.equal(mock.resumeCalls[1].body.approvalId, beta.approvalId, "第二次必须用 beta 的 approvalId");
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// unknown 终态：安全文案、不给按钮、不提示直接重复删除，仍可继续聊天。
test("unknown 终态：提示不得重复删除、不可重试，输入框保持可用", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const approval = { threadId: "thread-browser-unknown", approvalId: "approval-browser-unknown", targetName: "未知结果稿" };
    mock.hold({ summary: "正在处理删除请求", approval });
    assert.ok(await sendMessage(page, `删除${approval.targetName}`));
    await waitForText(page, `允许删除「${approval.targetName}」内容吗？`, 15000);
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: approval.threadId, approvalId: approval.approvalId, decision: "approve" } },
      { type: "run.error", data: { code: "APPROVAL_RESUME_FAILED", message: "结果无法确认", outcome: "unknown", retryable: false } },
    ] });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "删除结果未知，无法确认是否已执行；已禁止重试，请不要直接重复删除", 10000);
    const noticeText = await page.$eval('[data-testid="approval-verification-status"]', node => node.textContent || "");
    assert.ok(!noticeText.includes("重新发起删除"), "结果未知不得提示直接重新发起删除");
    assert.equal(await page.$(APPROVAL_CARD), null, "unknown 不得恢复审批卡");
    assert.equal(await hasApprovalButtons(page), false, "unknown 不得重新提供原审批按钮");
    assert.equal(await composerReady(page), true, "unknown 提示不得挡住输入框");
    assert.equal(mock.resumeCalls.length, 1);

    mock.normal();
    assert.ok(await sendMessage(page, "未知之后继续聊天"));
    await waitForText(page, "已收到：未知之后继续聊天", 10000);
    assert.equal(mock.resumeCalls.length, 1, "继续聊天不得自动重试原删除");
    assert.equal(await hasApprovalButtons(page), false, "聊天后仍不得重新提供原审批按钮");
    assert.deepEqual(errors, []);
  }, { isolated: true });
});
