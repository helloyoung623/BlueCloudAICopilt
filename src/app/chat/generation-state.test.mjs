import assert from "node:assert/strict";
import { test } from "node:test";
import {
  beginBody,
  classifyStreamEnd,
  endGeneration,
  finalizeBodyOnlyMessages,
  finalizeInterruptedMessages,
  isGenerating,
  startGeneration,
} from "./generation-state.ts";

const msg = (role, extra = {}) => ({ role, text: "", ...extra });

test("startGeneration 请求发出即进入生成中", () => {
  const state = startGeneration(7);
  assert.equal(state.runId, 7);
  assert.equal(state.phase, "thinking");
  assert.equal(state.generating, true);
  assert.equal(isGenerating(state), true);
});

test("beginBody 正文流式输出阶段仍然可以停止", () => {
  const state = beginBody(startGeneration(7));
  assert.equal(state.phase, "body");
  assert.equal(state.generating, true);
  assert.equal(isGenerating(state), true);
});

test("endGeneration 正文结束后恢复发送按钮", () => {
  const state = endGeneration(beginBody(startGeneration(7)));
  assert.equal(state.phase, "idle");
  assert.equal(state.generating, false);
  assert.equal(isGenerating(state), false);
  assert.equal(isGenerating(undefined), false);
});

test("classifyStreamEnd 分清主动取消、正常收齐、正文完成追问缺失与正文未完成", () => {
  // 用户主动停止：请求被中断，不是故障。
  assert.equal(classifyStreamEnd({ aborted: true, sawAnswerEnd: false, sawRunEnd: false }), "cancelled");
  assert.equal(classifyStreamEnd({ aborted: true, sawAnswerEnd: true, sawRunEnd: false }), "cancelled");
  // 整轮收齐。
  assert.equal(classifyStreamEnd({ aborted: false, sawAnswerEnd: true, sawRunEnd: true }), "completed");
  // 正文发完了，追问没来：正文是真的，收尾但不报失败。
  assert.equal(classifyStreamEnd({ aborted: false, sawAnswerEnd: true, sawRunEnd: false }), "body-only");
  // 正文都没写完：异常结束，不能当成功。
  assert.equal(classifyStreamEnd({ aborted: false, sawAnswerEnd: false, sawRunEnd: false }), "failed");
});

test("run.paused 被分类为正常暂停而不是失败或完成", () => {
  assert.equal(classifyStreamEnd({ aborted: false, sawAnswerEnd: false, sawRunEnd: false, sawRunPaused: true }), "paused");
});

test("finalizeInterruptedMessages 保留正文与执行记录并标记已停止", () => {
  const messages = [
    msg("user", { text: "问题" }),
    msg("process", { thinking: true, runId: 7, text: "正在读取邮件", rounds: [{ summary: "正在读取邮件", actions: [], progress: { shown: 0, batchStart: 0 } }] }),
    msg("ai", { text: "第一段正文", streaming: true, runId: 7 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });

  assert.equal(next[0], messages[0], "用户消息不受影响");
  assert.equal(next[1].thinking, false, "思考块不再转圈");
  assert.equal(next[1].stopped, true, "未完成的执行过程标记为已停止");
  assert.equal(next[1].rounds, messages[1].rounds, "已记下的执行记录原样保留");
  assert.equal(next[2].text, "第一段正文", "已收到的正文保留");
  assert.equal(next[2].streaming, false, "正文不再处于流式状态");
  assert.equal(next[2].bodyDone, true, "正文收尾，操作项可以出现");
  assert.ok(Number.isFinite(next[2].at), "已显示的部分正文也应有时间");
  assert.equal(messages[1].thinking, true, "原数组不被修改");
  assert.equal(messages[2].streaming, true, "原数组不被修改");
});

test("finalizeInterruptedMessages 当前轮的执行过程不再显示任务已完成", () => {
  // 工具已经跑完、正文还在流的时候被用户停掉：这一轮算「已停止生成」，
  // 不能让用户看到「任务已完成」。
  const messages = [
    msg("process", { thinking: false, runId: 7 }),
    msg("ai", { text: "半截正文", streaming: true, runId: 7 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });
  assert.equal(next[0].stopped, true);
  assert.equal(next[0].thinking, false);
  assert.equal(next[1].text, "半截正文");
});

test("finalizeInterruptedMessages 不误伤更早已经完成的轮次", () => {
  const messages = [
    msg("process", { thinking: false, runId: 3 }),
    msg("ai", { text: "上一轮的回答", streaming: false, runId: 3 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });
  assert.equal(next[0].stopped, undefined, "别的轮次不该被标成已停止");
  assert.equal(next[0], messages[0]);
});

test("finalizeInterruptedMessages 一个字都没有时不留下空回答", () => {
  const next = finalizeInterruptedMessages([
    msg("user", { text: "问题" }),
    msg("ai", { text: "", streaming: true }),
    msg("ai", { text: "   ", streaming: true }),
  ]);
  assert.equal(next.length, 1);
  assert.equal(next[0].role, "user");
});

test("finalizeInterruptedMessages 已经结束的轮次原样保留", () => {
  const messages = [
    msg("process", { thinking: false, text: "已完成" }),
    msg("ai", { text: "回答", streaming: false }),
  ];
  const next = finalizeInterruptedMessages(messages);
  assert.equal(next[0], messages[0]);
  assert.equal(next[1], messages[1]);
  assert.equal(next[0].stopped, undefined, "正常完成不标已停止");
});

test("finalizeInterruptedMessages 清掉不会兑现的自动化卡片等待", () => {
  // 从弹窗发起创建时，正文先到、卡片要等 run.end 兜底。
  // 这一轮被停掉后卡片不会再来了：等待标记必须清掉，回答不能永远停在「等卡片」。
  const messages = [
    msg("ai", { text: "正在创建", streaming: true, runId: 7, automationPending: true }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });
  assert.equal(next[0].automationPending, false, "不再等卡片，操作项可以出现");
  assert.equal(next[0].automation, undefined, "没建出来的任务不伪造卡片");
  assert.equal(next[0].text, "正在创建", "已收到的正文保留");
});

test("finalizeInterruptedMessages 把真的建出来的卡片挂回这一轮的回答", () => {
  const card = { taskId: "automation-1", title: "每天早上汇总未读邮件" };
  const messages = [
    msg("ai", { text: "已创建", streaming: true, runId: 7, automationPending: true }),
    msg("ai", { text: "别的轮次", streaming: true, runId: 3 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true, automation: card });
  assert.equal(next[0].automation, card, "真的建出来的卡片挂回这一轮");
  assert.equal(next[0].automationPending, false);
  assert.equal(next[1].automation, undefined, "卡片不挂到别的轮次上");
});

test("finalizeBodyOnlyMessages 正文完成但追问缺失：正文保留、不标已停止", () => {
  // 连接先断了，推荐追问没来：正文是真的，收尾即可，不当失败也不当「已停止生成」。
  const messages = [
    msg("process", { thinking: false, runId: 7 }),
    msg("ai", { text: "写完的正文", streaming: true, runId: 7, automationPending: true, at: 123 }),
  ];
  const next = finalizeBodyOnlyMessages(messages, { runId: 7 });
  assert.equal(next[0].stopped, undefined, "执行过程跑完了，不标已停止");
  assert.equal(next[1].text, "写完的正文", "正文保留");
  assert.equal(next[1].streaming, false, "正文收尾");
  assert.equal(next[1].bodyDone, true);
  assert.equal(next[1].at, 123, "保留已记录的正文结束时间");
  assert.equal(next[1].automationPending, false, "不会再有卡片，清掉等待");
});

test("finalizeBodyOnlyMessages 已经收尾的回答原样保留", () => {
  const messages = [msg("ai", { text: "回答", streaming: false })];
  const next = finalizeBodyOnlyMessages(messages);
  assert.equal(next[0], messages[0]);
});

test("finalizeInterruptedMessages 任务已建出但正文还没开始：补一条只挂卡片的回答", () => {
  // create_automation 已经成功、answer.start 还没到：这一轮没有正文消息，
  // 但真的建出来的任务要留在会话里。正文留空，不编造内容，也不伪造任务成功。
  const card = { taskId: "automation-1", title: "每天早上汇总未读邮件" };
  const messages = [
    msg("user", { text: "建一个自动化任务" }),
    msg("process", { thinking: true, runId: 7 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true, automation: card });

  assert.equal(next.length, 3, "应补出一条挂卡片的消息");
  const created = next[2];
  assert.equal(created.role, "ai");
  assert.equal(created.text, "", "不伪造正文");
  assert.equal(created.automation, card, "真的建出来的卡片挂回会话");
  assert.equal(created.automationPending, false, "不再等卡片");
  assert.equal(created.runId, 7, "归属这一轮");
  assert.equal(next[1].stopped, true, "没跑完的执行过程显示已停止生成");
});

test("finalizeInterruptedMessages 没有卡片时不补消息", () => {
  const messages = [msg("process", { thinking: true, runId: 7 })];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });
  assert.equal(next.length, 1, "没有真实卡片就不补空消息");
  assert.equal(next[0].role, "process");
});

test("finalizeInterruptedMessages 这一轮已有正文消息时卡片挂在原回答上", () => {
  const card = { taskId: "automation-1", title: "每天早上汇总未读邮件" };
  const messages = [
    msg("ai", { text: "已经建好了", streaming: true, runId: 7 }),
  ];
  const next = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true, automation: card });
  assert.equal(next.length, 1, "不再补第二条消息");
  assert.equal(next[0].automation, card);
  assert.equal(next[0].text, "已经建好了");
});

test("无工具正文主动取消仍记录停止，真正正文收尾不加停止状态", () => {
  const messages = [msg("user", { text: "问题" }), msg("ai", { text: "半截", streaming: true, runId: 7 })];
  const stopped = finalizeInterruptedMessages(messages, { runId: 7, interrupted: true });
  assert.equal(stopped[1].stopped, true);
  assert.equal(stopped[1].streaming, false);
  assert.equal(stopped[1].text, "半截");
  const completed = finalizeBodyOnlyMessages(messages, { runId: 7 });
  assert.equal(completed[1].stopped, undefined);
});


test("连接等待演示：失败/重试、取消覆盖迟到成功、成功不重复续接", async () => {
  const { createDemoConnectorTask, transitionDemoConnector, advanceDemoConnector } = await import("./connector-request.ts");
  const { conversationActivity } = await import("./generation-state.ts");
  const { derivePendingApprovalTaskIds } = await import("./conversation-state.ts");
  const task = createDemoConnectorTask(591);
  const id = task.messages[1].connectorRequest.id;
  assert.equal(conversationActivity(task.messages).pending, true);
  assert.deepEqual([...derivePendingApprovalTaskIds([task])], [591]);
  assert.equal(transitionDemoConnector(task.messages, id, "connected"), task.messages);
  let messages = transitionDemoConnector(task.messages, id, "connecting");
  assert.equal(conversationActivity(messages).pending, true);
  assert.equal(transitionDemoConnector(messages, id, "connecting"), messages);
  messages = transitionDemoConnector(messages, id, "failed");
  assert.equal(conversationActivity(messages).pending, true);
  messages = transitionDemoConnector(messages, id, "connecting");
  assert.equal(transitionDemoConnector(messages, id, "connected", 1), messages, "上一次尝试的迟到结果不得覆盖新重试");
  let cancelled = transitionDemoConnector(messages, id, "cancelled");
  assert.equal(conversationActivity(cancelled).pending, false);
  assert.equal(cancelled[1].processDurationMs, 0);
  assert.equal(conversationActivity(cancelled).completed, false);
  assert.equal(transitionDemoConnector(cancelled, id, "connected"), cancelled);
  const resumed = transitionDemoConnector(messages, id, "connected", 2, 42);
  assert.deepEqual(conversationActivity(resumed), {pending:false,running:true,completed:false});
  assert.equal(resumed.length,2);
  assert.equal(advanceDemoConnector(resumed,id,2,2,42),resumed);
  let success = resumed;
  for(let step=1;step<=3;step++) success=advanceDemoConnector(success,id,2,step,42);
  assert.deepEqual(conversationActivity(success), {pending:false,running:false,completed:true});
  assert.ok(success[2].needsTypewriter && Number.isFinite(success[2].at));
  assert.ok(Number.isFinite(success[1].processDurationMs));
  assert.equal(advanceDemoConnector(success,id,2,3,42),success);
  assert.equal(success[1].rounds, task.messages[1].rounds);
  assert.equal(success.length, 3);
  assert.equal(transitionDemoConnector(success, id, "connected"), success);
  assert.equal(transitionDemoConnector(messages.map(m=>m.connectorRequest?{...m,connectorRequest:{...m.connectorRequest,demo:false}}:m),id,"connected").length,2);
});

test("关闭意图保留前序执行且不发送回答或遗留续接凭证", async () => {
  const { cancelIntentConfirmation } = await import("./intent-lifecycle.ts");
  const group = { id: "q", questions: [], answers: {}, current: 0, status: "pending", continuation: { token: "local-test-token" } };
  const old = [{ role: "process", text: "", waitingIntentId: "q", intentElapsedMs: 200, processDurationMs: 300 }, { role: "ai", text: "请确认", intentConfirmation: group }];
  const next = cancelIntentConfirmation(old, { ...group, status: "cancelled" }, 1000);
  assert.equal(next[0].waitingIntentId, undefined);
  assert.equal(next[0].cancelledIntentId, "q");
  assert.equal(next[0].processDurationMs, 500);
  assert.equal(next[1].intentConfirmation.continuation, undefined);
  assert.equal(next.filter(m => m.role === "user").length, 0);
  assert.equal(next[2].text, "由于未收到回答，无法继续处理");
  assert.equal(cancelIntentConfirmation(next, { ...group, status: "cancelled" }), next);
});
