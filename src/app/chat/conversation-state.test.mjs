import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adoptConversationSnapshot,
  canRetryUserMessage,
  conversationReducer,
  derivePendingApprovalTaskIds,
  deriveRunningTaskIds,
  deriveUnreadState,
  findLastIndex,
  freezePreviousMessages,
  getAnswerDoneKey,
  initialConversationState,
  markConversationRead,
  retryUserMessages,
  sameIdSet,
  sameSidebarTasks,
  toInstantMessages,
  toSidebarTasks,
  updateConversationInHistory,
} from "./conversation-state.ts";

const msg = (role, extra = {}) => ({ role, text: "", ...extra });

test("getAnswerDoneKey uses the stable run id when present", () => {
  const messages = [
    msg("user", { text: "hi" }),
    msg("ai", { text: "draft", runId: 7, followUps: ["later"] }),
  ];
  assert.equal(getAnswerDoneKey(12, messages), "12|run-7");
  // 正文和追问变化都不应改变 key
  assert.equal(getAnswerDoneKey(12, [messages[0], { ...messages[1], text: "longer", followUps: ["a", "b"] }]), "12|run-7");
});

test("getAnswerDoneKey falls back for demo messages and returns null with no answer", () => {
  assert.equal(getAnswerDoneKey(null, [msg("ai", { text: "demo", followUps: ["a", "b"] })]), "draft|demo|a|b");
  assert.equal(getAnswerDoneKey(3, [msg("user")]), null);
});

test("freezePreviousMessages keeps running process untouched and marks old messages instant", () => {
  const messages = [
    msg("user", { text: "old" }),
    msg("ai", { text: "old answer" }),
    msg("process", { thinking: true, text: "running" }),
    msg("process", { thinking: false, text: "done" }),
  ];
  const next = freezePreviousMessages(messages);
  assert.equal(next[0].instant, true);
  assert.equal(next[1].instant, true);
  assert.equal(next[2].instant, undefined);
  assert.equal(next[2].thinking, true);
  assert.equal(next[3].instant, true);
  assert.equal(messages[0].instant, undefined, "原数组不被修改");
});

test("toInstantMessages clears the typewriter flag for history loads", () => {
  const [next] = toInstantMessages([msg("ai", { needsTypewriter: true })]);
  assert.equal(next.instant, true);
  assert.equal(next.needsTypewriter, false);
});

test("updateConversationInHistory only updates the target conversation", () => {
  const history = [
    { id: 1, title: "A", messages: [msg("user", { text: "a" })] },
    { id: 2, title: "B", messages: [msg("user", { text: "b" })] },
  ];
  const next = updateConversationInHistory(history, 2, list => [...list, msg("ai", { text: "reply" })]);
  assert.equal(next[0], history[0]);
  assert.equal(next[1].messages.length, 2);
  assert.equal(next[1].messages[1].text, "reply");
  assert.equal(history[1].messages.length, 1, "原历史不被修改");
});

test("deriveUnreadState completes tasks and clears unread for tasks still running", () => {
  const history = [
    { id: 1, title: "完成的任务", messages: [msg("process", { thinking: false }), msg("ai", { text: "done" })] },
    { id: 2, title: "仍在运行", messages: [msg("process", { thinking: true })] },
  ];
  const previousThinking = new Map([[1, true], [2, false]]);
  const derived = deriveUnreadState(history, previousThinking, null, new Set([2]));

  assert.deepEqual([...derived.unread], [1]);
  assert.equal(derived.thinking.get(1), false);
  assert.equal(derived.thinking.get(2), true);
});

test("deriveUnreadState does not mark the active conversation unread", () => {
  const history = [{ id: 9, title: "当前", messages: [msg("process", { thinking: false }), msg("ai")] }];
  const derived = deriveUnreadState(history, new Map([[9, true]]), 9, new Set());
  assert.equal(derived.unread.size, 0);
});

test("markConversationRead removes only the opened task", () => {
  const next = markConversationRead(new Set([1, 2]), 2);
  assert.deepEqual([...next], [1]);
  assert.equal(markConversationRead(new Set([1]), 9).size, 1);
});

test("findLastIndex matches native semantics without ES2023 lib", () => {
  const items = [{ v: 1 }, { v: 2 }, { v: 2 }];
  assert.equal(findLastIndex(items, item => item.v === 2), 2);
  assert.equal(findLastIndex(items, () => false), -1);
});

const withConversations = (conversations, activeId = null) => {
  const seeded = conversationReducer(initialConversationState, {
    type: "updateConversations",
    updater: () => conversations,
  });
  return conversationReducer(seeded, { type: "select", id: activeId });
};

test("活动会话消息只有一份：写入直接落在会话上，切走再回来内容不变", () => {
  const base = withConversations([
    { id: 1, title: "A", messages: [msg("user", { text: "问题一" })] },
    { id: 2, title: "B", messages: [msg("user", { text: "问题二" })] },
  ], 1);
  const updated = conversationReducer(base, {
    type: "updateMessages",
    id: 1,
    updater: list => [...list, msg("ai", { text: "回答一" })],
  });
  assert.equal(updated.conversations[0].messages.length, 2);
  assert.equal(updated.conversations[1], base.conversations[1]);
  assert.deepEqual(updated.draft, [], "活动消息不会复制进草稿");

  const away = conversationReducer(updated, { type: "select", id: null });
  assert.equal(away.conversations[0].messages, updated.conversations[0].messages, "切走不改历史消息");
  const back = conversationReducer(away, { type: "select", id: 1 });
  assert.equal(back.conversations[0].messages.length, 2, "切回来仍只有那一份消息");
  assert.equal(base.conversations[0].messages.length, 1, "reducer 不修改原状态");
});

test("未建会话时的消息留在草稿，建会话后写入目标会话不串到草稿", () => {
  let state = conversationReducer(initialConversationState, {
    type: "updateMessages",
    id: null,
    updater: list => [...list, msg("user", { text: "草稿问题" })],
  });
  assert.equal(state.draft.length, 1);
  state = conversationReducer(state, {
    type: "updateConversations",
    updater: () => [{ id: 7, title: "草稿问题", messages: [] }],
  });
  state = conversationReducer(state, { type: "select", id: 7 });
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 7,
    updater: list => [...list, msg("ai", { text: "回答" })],
  });
  assert.equal(state.draft.length, 1, "草稿独立保留");
  assert.equal(state.conversations[0].messages.length, 1);
  assert.equal(state.conversations[0].messages[0].text, "回答");
});

test("后台会话完成后未读由 reducer 派生，打开即清除", () => {
  let state = withConversations([
    { id: 1, title: "当前", messages: [] },
    { id: 2, title: "后台", messages: [] },
  ], 1);
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 2,
    updater: () => [msg("process", { thinking: true })],
  });
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 2,
    updater: () => [msg("process", { thinking: false }), msg("ai", { text: "后台回答" })],
  });
  assert.deepEqual([...state.unread], [2], "不在看的会话完成才标未读");
  assert.equal(state.conversations[1].messages[1].text, "后台回答", "后台消息没有丢");

  state = conversationReducer(state, { type: "select", id: 2 });
  assert.equal(state.unread.size, 0, "打开会话立即已读");
});

test("删除会话后迟到的消息回调不会重建会话或污染别的会话", () => {
  let state = withConversations([
    { id: 1, title: "保留", messages: [msg("user", { text: "a" })] },
    { id: 2, title: "删除", messages: [] },
  ], 1);
  state = conversationReducer(state, { type: "updateConversations", updater: list => list.filter(item => item.id !== 2) });
  const afterDelete = state;
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 2,
    updater: list => [...list, msg("ai", { text: "迟到" })],
  });
  assert.equal(state, afterDelete, "不存在的会话更新被忽略");
  assert.equal(state.conversations.length, 1);
  assert.equal(state.conversations[0].title, "保留");
});

test("切换会话期间后台流继续更新原会话，切回来内容不丢也不串台", () => {
  let state = withConversations([
    { id: 1, title: "A", messages: [msg("user", { text: "问题" }), msg("process", { thinking: true, runId: 9 })] },
    { id: 2, title: "B", messages: [msg("user", { text: "另一个问题" })] },
  ], 1);
  const beforeSwitch = state.conversations[0].messages;

  state = conversationReducer(state, { type: "select", id: null });
  assert.equal(state.conversations[0].messages, beforeSwitch, "切走本身不改写消息");

  // 切走后这条会话的流式回调按 id 继续落库：先出正文，再把 streaming 收尾。
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 1,
    updater: list => [
      ...list.slice(0, -1),
      msg("process", { thinking: false, runId: 9 }),
      msg("ai", { text: "后台正文", runId: 9, streaming: true }),
    ],
  });
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 1,
    updater: list => list.map(m => (m.streaming ? { ...m, text: "后台正文完整", streaming: false } : m)),
  });

  assert.equal(state.conversations[0].messages[2].text, "后台正文完整");
  assert.equal(state.conversations[1].messages.length, 1, "另一个会话没有被牵连");
  assert.deepEqual(state.draft, [], "后台更新不会复制进草稿");

  state = conversationReducer(state, { type: "select", id: 2 });
  assert.equal(state.conversations[0].messages[2].text, "后台正文完整", "看别的会话时原会话内容仍在");
  state = conversationReducer(state, { type: "select", id: 1 });
  assert.equal(state.conversations[0].messages[2].text, "后台正文完整", "切回来看到的是后台更新的内容");
  assert.equal(beforeSwitch.length, 2, "reducer 不修改旧快照");
});

test("切回会话时的 instant 标记基于 reducer 当前消息，旧快照不会覆盖后台更新", () => {
  let state = withConversations([
    { id: 1, title: "A", messages: [msg("user", { text: "问题" })] },
  ], 1);
  const staleSnapshot = state.conversations[0].messages;
  state = conversationReducer(state, { type: "select", id: null });
  state = conversationReducer(state, {
    type: "updateMessages",
    id: 1,
    updater: list => [...list, msg("ai", { text: "刚到的后台回答" })],
  });
  state = conversationReducer(state, { type: "select", id: 1 });

  // App 的切回路径：用 updater 在 reducer 内标记 instant，而不是写切换前取到的数组。
  state = conversationReducer(state, { type: "updateMessages", id: 1, updater: toInstantMessages });
  const messages = state.conversations[0].messages;
  assert.equal(messages.length, 2, "刚到的后台回答没有被旧快照盖掉");
  assert.equal(messages[1].text, "刚到的后台回答");
  assert.ok(messages.every(m => m.instant && m.needsTypewriter === false), "历史消息不重播打字机");
  assert.equal(staleSnapshot.length, 1, "旧快照保持不可变");
});

// ── 侧栏投影：只保留轻量字段，流式正文变化不影响它 ─────────────────────────────
const conversation = (id, extra = {}) => ({ id, title: `任务 ${id}`, messages: [msg("user", { text: "hi" })], ...extra });

test("toSidebarTasks 丢掉消息正文，其余字段原样保留", () => {
  const tasks = toSidebarTasks([conversation(1, { projectId: 9, pinned: true, createdAt: 1700 })]);
  assert.deepEqual(tasks, [{ id: 1, title: "任务 1", projectId: 9, pinned: true, createdAt: 1700 }]);
  assert.equal("messages" in tasks[0], false, "侧栏投影不应带 messages");
});

test("sameSidebarTasks 只比较轻量字段：正文追加不算变化，标题/归属/置顶/归档改动算变化", () => {
  const before = toSidebarTasks([conversation(1), conversation(2, { projectId: 3 })]);
  const afterStreaming = toSidebarTasks([
    { ...conversation(1), messages: [msg("user", { text: "hi" }), msg("ai", { text: "流式正文" })] },
    conversation(2, { projectId: 3 }),
  ]);
  assert.equal(sameSidebarTasks(before, afterStreaming), true, "流式正文增长不应让侧栏认为任务变了");

  assert.equal(sameSidebarTasks(before, toSidebarTasks([{ ...conversation(1), title: "改名" }, conversation(2, { projectId: 3 })])), false);
  assert.equal(sameSidebarTasks(before, toSidebarTasks([conversation(1), conversation(2, { projectId: 4 })])), false);
  assert.equal(sameSidebarTasks(before, toSidebarTasks([conversation(1, { pinned: true }), conversation(2, { projectId: 3 })])), false);
  assert.equal(sameSidebarTasks(before, toSidebarTasks([conversation(1, { archived: true }), conversation(2, { projectId: 3 })])), false);
  assert.equal(sameSidebarTasks(before, toSidebarTasks([conversation(2, { projectId: 3 })])), false, "数量变化算变化");
});

test("deriveRunningTaskIds 带上后台在执行中的会话，活动会话按传入标记补", () => {
  const conversations = [
    { ...conversation(1), messages: [msg("process", { thinking: true })] },
    { ...conversation(2), messages: [msg("ai", { text: "done" })] },
  ];
  assert.deepEqual([...deriveRunningTaskIds(conversations, null, false)], [1]);
  assert.deepEqual([...deriveRunningTaskIds(conversations, 2, true)], [1, 2], "当前会话正文完但推荐问题未落地时也算执行中");
  assert.deepEqual([...deriveRunningTaskIds(conversations, 2, false)], [1], "当前会话已完成时不补");
  assert.deepEqual([...deriveRunningTaskIds(conversations, null, true)], [1], "没有活动会话时不补任何 id");
});

test("待确认任务仅包含仍有待审批消息的会话", () => {
  const approval = status => msg("result", { approval: { status } });
  const conversations = [
    conversation(1, { messages: [approval("approved"), approval("pending")] }),
    conversation(2, { messages: [approval("rejected"), approval("failed"), approval("expired")] }),
    conversation(3, { messages: [approval("pending"), approval("pending")] }),
    conversation(4),
  ];
  assert.deepEqual([...derivePendingApprovalTaskIds(conversations)], [1, 3]);
  conversations[0].messages[1] = approval("approved");
  conversations[2].messages[0] = approval("rejected");
  assert.deepEqual([...derivePendingApprovalTaskIds(conversations)], [3]);
  conversations[2].messages[1] = approval("approved");
  assert.deepEqual([...derivePendingApprovalTaskIds(conversations)], []);
});

test("待确认问题组也显示待确认，完成或取消后移除", () => {
  const question = status => msg("ai", { intentConfirmation: { status } });
  const conversations = [
    conversation(1, { messages: [question("pending")] }),
    conversation(2, { messages: [question("completed")] }),
    conversation(3, { messages: [question("cancelled")] }),
  ];
  assert.deepEqual([...derivePendingApprovalTaskIds(conversations)], [1]);
  conversations[0].messages[0] = question("completed");
  assert.deepEqual([...derivePendingApprovalTaskIds(conversations)], []);
});

test("sameIdSet 按内容比较，避免每帧新建 Set 让 memo 失效", () => {
  assert.equal(sameIdSet(new Set([1, 2]), new Set([2, 1])), true);
  assert.equal(sameIdSet(new Set([1]), new Set([1, 2])), false);
  assert.equal(sameIdSet(new Set(), new Set()), true);
});

// 未读集合直接进 ConversationDomain，被 Sidebar 的 Context 当依赖读。
// 内容没变却换了新 Set，侧栏就会跟着每一个流式 token 重渲染（memo 也拦不住）。
test("未读内容没变时保持同一份引用：流式更新不会让侧栏每帧换依赖", () => {
  const conversations = [{ id: 1, title: "任务", createdAt: 0, messages: [msg("process", { thinking: true })] }];
  const thinking = new Map([[1, true]]);
  // 1 号还在执行（清未读）、2 号早就是未读：这一帧未读内容不变
  const unread = new Set([2]);

  const running = deriveUnreadState(conversations, thinking, 1, unread);
  assert.equal(running.unread, unread, "没有未读变化时必须返回原集合");

  assert.equal(markConversationRead(unread, 1), unread, "已读集合里没有这个 id 时不换新 Set");

  // 真正清掉未读时才换新集合
  const cleared = markConversationRead(new Set([1, 2]), 1);
  assert.notEqual(cleared, undefined);
  assert.deepEqual([...cleared], [2]);
  assert.notEqual(cleared, unread);
});

test("reducer 连续更新消息时 unread 引用不变（未读没有变化）", () => {
  let state = conversationReducer(initialConversationState, {
    type: "updateConversations",
    updater: () => [{ id: 1, title: "任务", createdAt: 0, messages: [] }],
  });
  state = conversationReducer(state, { type: "select", id: 1 });
  const unread = state.unread;

  // 模拟一串流式更新：每个 token 一次 updateMessages
  for (let i = 0; i < 3; i += 1) {
    const next = conversationReducer(state, {
      type: "updateMessages",
      id: 1,
      updater: prev => [...prev, msg("ai", { text: `片段${i}` })],
    });
    assert.notEqual(next, state, "消息变了，状态要换新对象");
    assert.equal(next.unread, unread, "未读没变，集合引用必须保持");
    state = next;
  }
});

test("React 侧只采纳快照：误传带 updater 的 action 也不会执行副作用", () => {
  const state = conversationReducer(initialConversationState, {
    type: "updateConversations",
    updater: () => [{ id: 1, title: "任务", createdAt: 0, messages: [] }],
  });
  let runs = 0;
  const ignored = adoptConversationSnapshot(state, {
    type: "updateMessages",
    id: 1,
    updater: () => {
      runs += 1;
      return [];
    },
  });
  assert.equal(ignored, state, "非 replace 的 action 不改变 React 侧状态");
  assert.equal(runs, 0, "updater 只允许在 store 里执行一次");

  const snapshot = { ...state, activeId: 1 };
  assert.equal(adoptConversationSnapshot(state, { type: "replace", state: snapshot }), snapshot);
  assert.equal(adoptConversationSnapshot(state, { type: "replace", state: snapshot }), snapshot, "StrictMode 重复调用仍是同一份快照");
});

// ── 删除会话：会话域状态必须一起回收 ─────────────────────────────────────────
// 未读/推荐 key 都按会话 id 记账，会话删了不剔除就会永久留在内存里（每删一个多一条）。
const deletableState = (extra = {}) => ({
  ...initialConversationState,
  conversations: [conversation(1), conversation(2)],
  unread: new Set([1, 2]),
  thinking: new Map([[1, true], [2, false]]),
  shownRecommendations: new Set(["1|run-1", "1|run-2", "2|run-7", "10|run-1"]),
  ...extra,
});

test("删除会话：连带清掉它的未读、执行中记忆和已展示推荐 key", () => {
  const next = conversationReducer(deletableState({ activeId: null }), { type: "deleteConversations", ids: [1] });

  assert.deepEqual(next.conversations.map(item => item.id), [2], "只移除被删除的会话");
  assert.deepEqual([...next.unread], [2], "被删会话的未读要回收");
  assert.equal(next.thinking.has(1), false, "被删会话的执行中记忆要回收");
  assert.deepEqual([...next.shownRecommendations], ["2|run-7", "10|run-1"], "按 `${id}|` 前缀精确清键");
});

test("删除会话：其他会话的数据原样保留，前缀不误伤（id=1 不动 id=10）", () => {
  // 没有打开任何会话时删列表里的任务：2 号的未读、执行中记忆、推荐 key 都必须留下。
  const next = conversationReducer(deletableState({ activeId: null }), { type: "deleteConversations", ids: [1] });

  assert.deepEqual([...next.unread], [2], "2 号的未读保留");
  assert.equal(next.thinking.get(2), false, "2 号的执行中记忆保留");
  assert.equal(next.shownRecommendations.has("2|run-7"), true);
  assert.equal(next.shownRecommendations.has("10|run-1"), true, "10| 的键不能被 1| 的前缀清掉");
  assert.equal(next.conversations[0].messages.length, 1, "留下的会话消息不变");

  // 删的不是当前打开的会话：activeId 不跟着动。
  const whileOpen = conversationReducer(deletableState({ activeId: 2 }), { type: "deleteConversations", ids: [1] });
  assert.equal(whileOpen.activeId, 2, "删的不是当前会话，activeId 不动");
});

test("删除会话：删的是当前打开的会话时退回空白会话，草稿不受影响", () => {
  const draft = [msg("user", { text: "草稿" })];
  const next = conversationReducer(deletableState({ activeId: 1, draft }), { type: "deleteConversations", ids: [1] });

  assert.equal(next.activeId, null, "activeId 不能继续指向已删除的会话");
  assert.equal(next.draft, draft, "草稿不是会话状态，删除会话不能动它");
  assert.deepEqual([...next.unread], [2]);
});

test("删除会话：没有相关记录时保持原引用，删除不存在的 id 不发布新状态", () => {
  const unread = new Set([3]);
  const shownRecommendations = new Set(["3|run-1"]);
  const before = {
    ...initialConversationState,
    conversations: [conversation(1), conversation(3)],
    unread,
    shownRecommendations,
  };

  const next = conversationReducer(before, { type: "deleteConversations", ids: [1] });
  assert.deepEqual(next.conversations.map(item => item.id), [3]);
  assert.equal(next.unread, unread, "未读内容没变就不换引用（侧栏依赖它）");
  assert.equal(next.shownRecommendations, shownRecommendations, "推荐 key 没变也不换引用");

  const missing = conversationReducer(next, { type: "deleteConversations", ids: [99] });
  assert.equal(missing, next, "删不存在的会话是 no-op");
  assert.equal(conversationReducer(next, { type: "deleteConversations", ids: [] }), next, "空 ids 是 no-op");
});

test("批量删除（删项目）：多个会话的会话域状态一起回收", () => {
  const next = conversationReducer(deletableState({ activeId: 2 }), { type: "deleteConversations", ids: [1, 2] });

  assert.deepEqual(next.conversations, []);
  assert.equal(next.unread.size, 0);
  assert.equal(next.thinking.size, 0);
  assert.deepEqual([...next.shownRecommendations], ["10|run-1"], "不属于被删会话的键要留着");
  assert.equal(next.activeId, null);
});

test("canRetryUserMessage：只有最后一条失败的用户提问才可重试", () => {
  const failed = msg("user", { text: "失败了", sendState: "failed" });
  assert.equal(canRetryUserMessage([failed], 0), true, "最后一条失败提问可重试");
  assert.equal(canRetryUserMessage([failed, msg("process", { thinking: false })], 0), true, "后面的执行过程不算用户新对话");
  assert.equal(canRetryUserMessage([msg("ai", { text: "上一轮" }), failed], 1), true);
  assert.equal(canRetryUserMessage([failed, msg("user", { text: "新对话" })], 0), false, "用户再发了对话后旧消息不再重试");
  assert.equal(canRetryUserMessage([failed, msg("user", { text: "提示", sendState: "info" })], 0), false);
  assert.equal(canRetryUserMessage([msg("user", { text: "提示", sendState: "info" })], 0), false, "info 态不可重试");
  assert.equal(canRetryUserMessage([msg("ai", { text: "回答" })], 0), false, "非用户消息不可重试");
  assert.equal(canRetryUserMessage([failed], 3), false, "下标越界不可重试");
});

test("retryUserMessages：沿用原用户消息重新挂执行过程，不追加重复提问", () => {
  const failed = msg("user", { text: "原提问", at: 100, sendState: "failed", attachments: [{ id: "a" }] });
  const process = msg("process", { thinking: true, runId: 9 });
  const next = retryUserMessages([msg("ai", { text: "上一轮回答" }), failed, msg("ai", { text: "失败残留" })], 1, process);

  assert.equal(next.length, 3, "保留原消息并挂上新的执行过程，原消息之后的残留截掉");
  assert.equal(next[0].instant, true, "更早的消息切成历史态，不重播打字机");
  assert.equal(next[1].role, "user");
  assert.equal(next[1].text, "原提问");
  assert.equal(next[1].at, 100);
  assert.deepEqual(next[1].attachments, [{ id: "a" }], "原消息附件保留");
  assert.equal(next[1].sendState, undefined, "失败标记清除");
  assert.equal(next.filter(m => m.role === "user").length, 1, "不追加重复的用户消息");
  assert.equal(next[2], process, "执行过程接在原用户消息之后");
  assert.equal(failed.sendState, "failed", "不修改原消息对象");
});

test("后台任务正文流式与 answer.end 后等待收尾均保持运行，真正结束才未读", () => {
  let state = withConversations([{ id: 1, title: "A", messages: [] }, { id: 2, title: "B", messages: [] }], null);
  const prompt = msg("user", { text: "当前请求" });
  const update = (id, messages) => {
    state = conversationReducer(state, { type: "updateMessages", id, updater: messages });
  };
  const running = () => [...deriveRunningTaskIds(state.conversations, state.activeId, false)];
  update(1, [prompt, msg("process", { thinking: true, runId: 1 })]);
  update(2, [prompt, msg("process", { thinking: true, runId: 2 })]);
  assert.deepEqual(running(), [1, 2]);
  update(1, [prompt, msg("ai", { streaming: true, text: "正文一半", runId: 1 })]);
  assert.deepEqual(running(), [1, 2]);
  assert.deepEqual([...state.unread], []);
  update(1, [prompt, msg("ai", { streaming: true, bodyDone: true, text: "正文已完等待收尾", runId: 1 })]);
  assert.deepEqual(running(), [1, 2]);
  assert.deepEqual([...state.unread], []);
  update(1, [prompt, msg("ai", { streaming: false, bodyDone: true, text: "正文已完", runId: 1 })]);
  assert.deepEqual(running(), [2]);
  assert.deepEqual([...state.unread], [1]);
  state = conversationReducer(state, { type: "select", id: 1 });
  assert.deepEqual([...state.unread], []);
});

test("待确认、停止、失败及仅有旧历史不能冒充新一轮完成未读", () => {
  const old = [msg("user"), msg("ai", { text: "旧回答", runId: 1 })];
  const prompt = msg("user", { text: "新请求" });
  const process = msg("process", { thinking: true, runId: 2 });
  const cases = [
    [prompt, { ...process, thinking: false, waitingApproval: true }, msg("ai", { approval: { status: "pending" } })],
    [prompt, { ...process, thinking: false, waitingIntentId: "question" }, msg("ai", { intentConfirmation: { status: "pending" } })],
    [{ ...prompt, sendState: "failed" }, msg("ai", { streaming: false, text: "半截失败", runId: 2 })],
    [{ ...prompt, sendState: "failed" }],
    [prompt, msg("ai", { streaming: false, bodyDone: true, stopped: true, text: "主动停止", runId: 2 })],
    [prompt, { ...process, thinking: false, stopped: true }, msg("ai", { streaming: false, text: "半截", runId: 2 })],
    [prompt],
  ];
  for (const terminal of cases) {
    const active = [{ id: 1, title: "A", messages: [...old, prompt, process] }];
    const previous = deriveUnreadState(active, new Map(), null, new Set());
    const history = [{ ...active[0], messages: [...old, ...terminal] }];
    assert.deepEqual([...deriveUnreadState(history, previous.thinking, null, previous.unread).unread], []);
    assert.deepEqual([...deriveRunningTaskIds(history, null, false)], []);
  }
  const historical = [{ id: 1, title: "旧任务", messages: old }];
  assert.equal(deriveUnreadState(historical, new Map(), null, new Set()).unread.size, 0);
});

test("审批/意图待确认时即使旧进程仍有thinking也不同时显示执行中", () => {
  for (const waiting of [msg("ai", { approval: { status: "pending" } }), msg("ai", { intentConfirmation: { status: "pending" } })]) {
    const history = [{ id: 1, title: "等待", messages: [msg("process", { thinking: true }), waiting] }];
    assert.deepEqual([...deriveRunningTaskIds(history, 1, true)], []);
    assert.deepEqual([...deriveUnreadState(history, new Map([[1, true]]), null, new Set()).unread], []);
    assert.deepEqual([...derivePendingApprovalTaskIds(history)], [1]);
  }
});

test("刷新后复用旧runId时不继承历史停止状态，多轮确认仍识别隐藏答复前的运行过程", () => {
  const old = [msg("user"), msg("process", { runId: 1, stopped: true }), msg("ai", { runId: 1, stopped: true, text: "旧取消" })];
  const next = [...old, msg("user", { text: "新请求" }), msg("process", { runId: 1, thinking: true }), msg("user", { hidden: true, text: "确认" })];
  const history = [{ id: 1, title: "任务", messages: next }];
  assert.deepEqual([...deriveRunningTaskIds(history, null, false)], [1]);
  const finished = [{ ...history[0], messages: [...next.map(message => message.thinking ? {...message, thinking:false} : message), msg("ai", { runId: 1, text: "新回答" })] }];
  assert.deepEqual([...deriveUnreadState(finished, new Map([[1,true]]), null, new Set()).unread], [1]);
});

test("侧栏最新活动只读取实际用户发送和AI回复时间，不跟流式正文变动", () => {
  const head=conversation(10,{messages:[msg("user",{at:100,text:"开始"}),msg("ai",{at:200,text:"结果"}),msg("process",{at:900,text:"过程"})]});
  const tasks=toSidebarTasks([head]);
  assert.equal(tasks[0].latestActivityAt,200);
  assert.equal(sameSidebarTasks(tasks,toSidebarTasks([{...head,messages:[...head.messages,msg("ai",{text:"流式正文"})]}])),true);
  assert.equal(sameSidebarTasks(tasks,toSidebarTasks([{...head,messages:[...head.messages,msg("user",{at:300,text:"继续"})]}])),false);
});
