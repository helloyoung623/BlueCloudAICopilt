import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimLocalConversationDeletionDecision,
  createLocalConversationDeletionApproval,
  createLocalConversationDeletionApprovalId,
  isLocalFileDeletionRequest,
  localFileDeletionTargetName,
  localDeletionFailureMessage,
  localDeletionResolutionMessage,
  parseLocalConversationDeletionIntent,
  parseLocalDeletionReference,
  resolveLocalDeletionReference,
  restoreLocalDeletionProcesses,
  resolveLocalConversationDeletionTarget,
  validateLocalConversationDeletionTarget,
} from "./browser-deletion.ts";

const conversations = [
  { id: 1, title: "项目周报", createdAt: 100, messages: [] },
  { id: 2, title: "保留会话", createdAt: 200, messages: [] },
  { id: 3, title: "同名会话", createdAt: 300, messages: [] },
  { id: 4, title: "同名会话", createdAt: 400, messages: [] },
];

test("parseLocalConversationDeletionIntent 只识别明确的会话删除请求", () => {
  assert.deepEqual(parseLocalConversationDeletionIntent("删除会话「项目周报」"), { targetName: "项目周报" });
  assert.deepEqual(parseLocalConversationDeletionIntent("请帮我删掉对话 项目周报。"), { targetName: "项目周报" });
  assert.deepEqual(parseLocalConversationDeletionIntent("麻烦移除任务『旧任务』"), { targetName: "旧任务" });
  assert.deepEqual(parseLocalConversationDeletionIntent("删除会话"), { targetName: "" });
  assert.equal(parseLocalConversationDeletionIntent("删除预算草稿.txt"), null);
  assert.equal(parseLocalConversationDeletionIntent("帮我查看会话内容"), null);
  assert.equal(parseLocalConversationDeletionIntent("不要删除会话"), null);
  assert.equal(parseLocalConversationDeletionIntent("删除会话中的消息"), null);
  assert.equal(parseLocalConversationDeletionIntent("删除任务里的文件"), null);
});

test("resolveLocalConversationDeletionTarget 解析唯一精确目标并拒绝歧义", () => {
  assert.deepEqual(resolveLocalConversationDeletionTarget(conversations, "「项目周报」"), {
    kind: "resolved",
    target: { id: 1, title: "项目周报", createdAt: 100 },
  });
  assert.deepEqual(resolveLocalConversationDeletionTarget(conversations, ""), { kind: "empty" });
  assert.deepEqual(resolveLocalConversationDeletionTarget(conversations, "不存在"), {
    kind: "not_found",
    query: "不存在",
  });
  assert.deepEqual(resolveLocalConversationDeletionTarget(conversations, "同名会话"), {
    kind: "ambiguous",
    query: "同名会话",
    count: 2,
  });
  assert.match(localDeletionResolutionMessage({ kind: "empty" }), /目标不明确/);
  assert.match(localDeletionResolutionMessage({ kind: "not_found", query: "不存在" }), /重新确认/);
  assert.match(localDeletionResolutionMessage({ kind: "ambiguous", query: "同名会话", count: 2 }), /目标不明确/);
});

test("本地审批记录绑定会话 id、标题与创建时间，不依赖服务端 thread", () => {
  const approval = createLocalConversationDeletionApproval({ id: 1, title: "项目周报", createdAt: 100 }, "local-fixed");
  assert.deepEqual(approval, {
    threadId: "",
    approvalId: "local-fixed",
    label: "删除会话",
    summary: "删除当前浏览器中的会话「项目周报」",
    status: "pending",
    targetName: "项目周报",
    local: "conversation",
    targetConversationId: 1,
    targetCreatedAt: 100,
  });
  assert.notEqual(createLocalConversationDeletionApprovalId(1, () => 0.1), createLocalConversationDeletionApprovalId(1, () => 0.1));
});

test("claimLocalConversationDeletionDecision 同一审批只允许进入一次", () => {
  const locks = new Set();
  assert.equal(claimLocalConversationDeletionDecision(locks, "local-1"), true);
  assert.equal(claimLocalConversationDeletionDecision(locks, "local-1"), false);
  assert.equal(claimLocalConversationDeletionDecision(locks, "local-2"), true);
  assert.equal(claimLocalConversationDeletionDecision(locks, ""), false);
});

test("validateLocalConversationDeletionTarget 在缺失或变化时拒绝删除", () => {
  const approval = createLocalConversationDeletionApproval({ id: 1, title: "项目周报", createdAt: 100 }, "local-fixed");
  assert.deepEqual(validateLocalConversationDeletionTarget(conversations, approval), {
    ok: true,
    target: { id: 1, title: "项目周报", createdAt: 100 },
  });
  assert.deepEqual(validateLocalConversationDeletionTarget(conversations.filter(item => item.id !== 1), approval), {
    ok: false,
    reason: "target_missing",
  });
  const renamed = conversations.map(item => item.id === 1 ? { ...item, title: "项目周报（已改名）" } : item);
  assert.deepEqual(validateLocalConversationDeletionTarget(renamed, approval), {
    ok: false,
    reason: "target_changed",
  });
  const recreated = conversations.map(item => item.id === 1 ? { ...item, createdAt: 101 } : item);
  assert.deepEqual(validateLocalConversationDeletionTarget(recreated, approval), {
    ok: false,
    reason: "target_changed",
  });
  assert.match(localDeletionFailureMessage("target_missing"), /不存在.*重新确认/);
  assert.match(localDeletionFailureMessage("target_changed"), /变化.*重新确认/);
  assert.equal(validateLocalConversationDeletionTarget(conversations, { ...approval, local: undefined }).ok, false);
});

test("isLocalFileDeletionRequest 识别明确删除文件/附件/PDF 的请求", () => {
  // 截图原句与常见明确请求
  assert.equal(isLocalFileDeletionRequest("删除文件『项目方案.pdf』"), true);
  assert.equal(isLocalFileDeletionRequest("删掉附件“简历.docx”"), true);
  assert.equal(isLocalFileDeletionRequest("请帮我移除 PDF 合同.pdf"), true);
  assert.equal(isLocalFileDeletionRequest("删除项目方案.pdf"), true);
  assert.equal(isLocalFileDeletionRequest("把文件「项目方案.pdf」删掉"), true);
  assert.equal(isLocalFileDeletionRequest("把附件删了"), true);
  assert.equal(isLocalFileDeletionRequest("删除多个文件"), true);
  assert.equal(localFileDeletionTargetName("删除文件「项目方案.pdf」"), "项目方案.pdf");
  assert.equal(localFileDeletionTargetName("把文件「项目方案.pdf」删掉"), "项目方案.pdf");
  assert.equal(localFileDeletionTargetName("删除所有文件「项目方案.pdf」"), "");
  assert.equal(isLocalFileDeletionRequest("删除文件"), true);
});

test("isLocalFileDeletionRequest 不拦截咨询、会话删除与无关聊天", () => {
  // 普通咨询仍走原聊天流程
  assert.equal(isLocalFileDeletionRequest("怎么删除文件？"), false);
  assert.equal(isLocalFileDeletionRequest("删除后还能恢复吗？"), false);
  assert.equal(isLocalFileDeletionRequest("删除文件前要备份吗？"), false);
  assert.equal(isLocalFileDeletionRequest("删除文件有什么影响"), false);
  assert.equal(isLocalFileDeletionRequest("如何批量删除附件"), false);
  // 会话删除继续走 PR #119 的审批卡
  assert.equal(isLocalFileDeletionRequest("删除会话「项目周报」"), false);
  assert.equal(isLocalFileDeletionRequest("删除会话「项目方案.pdf」"), false);
  assert.equal(isLocalFileDeletionRequest("删除会话「侧栏完整标题」"), false);
  // 不是删除文件本身的说法
  assert.equal(isLocalFileDeletionRequest("删除文件中的消息"), false);
  assert.equal(isLocalFileDeletionRequest("删除文件权限"), false);
  assert.equal(isLocalFileDeletionRequest("不要删除文件"), false);
  assert.equal(isLocalFileDeletionRequest("帮我看看这个文件"), false);
  assert.equal(isLocalFileDeletionRequest(""), false);
});

test("删除指代区分当前会话、上文目标、咨询和否定", () => {
  assert.equal(parseLocalDeletionReference("把刚才那个删了"), "recent");
  assert.equal(parseLocalDeletionReference("请帮我把刚才提到的文件删掉吧。"), "recent-file");
  assert.equal(parseLocalDeletionReference("删除当前会话"), "current-conversation");
  assert.equal(parseLocalDeletionReference("删除刚才那条会话"), "recent-conversation");
  assert.equal(parseLocalDeletionReference("不要删刚才那个"), null);
  assert.equal(parseLocalDeletionReference("把刚才那个删了会怎么样？"), null);
  assert.equal(parseLocalDeletionReference("删除文件「项目方案.pdf」"), null);
  assert.deepEqual(parseLocalConversationDeletionIntent("把会话「项目周报」删掉"), { targetName: "项目周报" });
});

test("指代只解析上一条用户消息中的唯一真实目标；不采信模型、附件或多个候选", () => {
  const source = { id: "file-1", name: "项目方案.pdf", createdAt: 100 };
  const projects = [{ id: 9, name: "工作项目", files: { sources: [source], artifacts: [] } }];
  const state = (text, attachments) => [{
    ...conversations[0], messages: [
      { role: "user", text, attachments },
      { role: "ai", text: "提到了「其他文件.pdf」" },
    ],
  }, ...conversations.slice(1)];
  const target = resolveLocalDeletionReference("recent", state("看看「项目方案.pdf」"), projects, 1);
  assert.equal(target?.local, "project-file");
  assert.equal(target?.targetFileId, "file-1");
  assert.equal(resolveLocalDeletionReference("recent-file", state("看看「项目方案.pdf」和其他文件.pdf"), projects, 1), null);
  assert.equal(resolveLocalDeletionReference("recent", state("没提到文件名"), projects, 1), null);
  assert.equal(resolveLocalDeletionReference("recent", state("看看「项目方案.pdf」", [{ name: "项目方案.pdf" }]), projects, 1), null);
  assert.equal(resolveLocalDeletionReference("recent", state("看看「项目方案.pdf」"), [], 1), null);
  assert.equal(resolveLocalDeletionReference("current-conversation", state("无关文字"), projects, 1)?.targetConversationId, 1);
});

test("刷新恢复旧待审批过程，未完成的目标核对停止且不生成审批", () => {
  const approval = createLocalConversationDeletionApproval({ id: 1, title: "项目周报" }, "existing");
  const process = { role: "process", text: "", thinking: true, localDeletionProcess: { id: "interrupted", stage: "check" } };
  const restored = restoreLocalDeletionProcesses([process, { role: "ai", text: "请确认", approval }]);
  assert.equal(restored[0].stopped, true);
  assert.equal(restored[0].thinking, false);
  assert.deepEqual(restored[1].localDeletionProcess, { id: "existing", stage: "waiting" });
  assert.equal(restored[2].approval.status, "pending");
  assert.equal(restoreLocalDeletionProcesses(restored).length, restored.length);
});
