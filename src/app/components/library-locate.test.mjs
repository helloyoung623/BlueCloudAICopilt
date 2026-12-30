import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildDemoLibrarySources,
  collectMessageFileRefs,
  demoTaskStableId,
  isUntouchedIntermediateDemoMessages,
  isUntouchedLegacyDemoMessages,
  libraryLocateFailureText,
  loadSourceLinks,
  recordRealArtifactSource,
  removeSourceLink,
  resolveLibraryFileLocation,
  saveSourceLinks,
  setSourceLink,
  sourceLinkErrorText,
  sourceLinksKey,
} from "./library-locate.ts";
// 真实历史数据快照：测试输入不经过待测构造器生成。
import {
  intermediateQuarterFiles,
  intermediateQuarterMessages,
  intermediateQuarterMessagesWithControlled,
  intermediateSheetFiles,
  intermediateSheetMessages,
  legacyQuarterFiles,
  legacyQuarterMessages,
  withTypewriterFlags,
} from "./library-locate.legacy-snapshots.mjs";

function memoryStorage(shared) {
  const data = shared ?? new Map();
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
  };
}

const files = [
  { id: "1", name: "项目方案.pdf", source: "季度经营复盘", size: "2.9MB" },
  { id: "2", name: "调研报告.docx", source: "星辰探索计划/过去对话摘要", size: "1.3MB" },
  { id: "3", name: "数据统计.xlsx", source: "数据看板搭建", size: "2.9MB" },
  { id: "4", name: "演示.pptx", source: "蓝海创新项目/市场调研", size: "2.9MB" },
  { id: "5", name: "设计参考.png", source: "用户体验优化", size: "1.2MB" },
];

function okLinks(result) {
  assert.equal(result.ok, true, `expected ok but got ${JSON.stringify(result)}`);
  return result.links;
}

// ── 演示种子 ────────────────────────────────────────────────────────────────

test("demo seed links every file to a distinct message carrying its stable ref", () => {
  const seed = buildDemoLibrarySources(files);
  assert.equal(Object.keys(seed.links).length, files.length);
  assert.equal(seed.conversations.length, new Set(files.map(file => file.source)).size);

  const targets = new Set();
  for (const file of files) {
    const link = seed.links[file.id];
    assert.ok(link, `${file.name} should have a link`);
    assert.ok(link.fileRef, `${file.name} should carry a stable ref`);
    const target = `${link.conversationId}:${link.messageIndex}`;
    assert.ok(!targets.has(target), `${file.name} must not share a target message`);
    targets.add(target);

    const conversation = seed.conversations.find(item => item.id === link.conversationId);
    assert.ok(conversation, `${file.name}: source conversation must exist`);
    const message = conversation.messages[link.messageIndex];
    assert.ok(message, `${file.name}: source message must exist`);
    const refs = collectMessageFileRefs(message);
    assert.ok(refs.some(item => item.ref === link.fileRef && item.name === file.name),
      `${file.name}: source message must carry the stable ref`);
  }
});

test("every demo library file comes from an AI artifact, never a user attachment", () => {
  const seed = buildDemoLibrarySources(files);
  for (const file of files) {
    const link = seed.links[file.id];
    const conversation = seed.conversations.find(item => item.id === link.conversationId);
    const message = conversation.messages[link.messageIndex];
    assert.equal(message.role, "ai", `${file.name}: source message must be an AI reply`);
    const refs = collectMessageFileRefs(message);
    assert.deepEqual(refs.map(item => item.kind), ["artifact"]);
    assert.equal(message.attachments, undefined, "library files must not be user uploads");
  }
  const allAttachments = seed.conversations.flatMap(item => item.messages.flatMap(message => message.attachments ?? []));
  assert.deepEqual(allAttachments, [], "no demo message should carry a user attachment");
});

// ── 老数据升级：真实历史快照 ────────────────────────────────────────────────
//
// 输入全部来自 library-locate.legacy-snapshots.mjs 里抄录的真实落盘数据，
// 不用待测构造器生成，避免「识别逻辑自己证明自己」。

test("第 1 代历史种子（真实产物/附件字段）未修改时可以安全升级", () => {
  assert.equal(isUntouchedLegacyDemoMessages(legacyQuarterMessages, legacyQuarterFiles), true);
  // 用户点开过任务后再次落盘，应用会补上 needsTypewriter: false；这是展示标记，仍算未修改。
  assert.equal(isUntouchedLegacyDemoMessages(
    withTypewriterFlags(legacyQuarterMessages), legacyQuarterFiles,
  ), true);
});

test("第 1 代历史种子被改动后保留原样", () => {
  const [userMessage, ...artifactMessages] = legacyQuarterMessages;
  const aiMessage = artifactMessages[0];
  const editAttachment = mutate => [mutate(userMessage), ...artifactMessages];
  const editArtifact = mutate => [userMessage, mutate(aiMessage), ...artifactMessages.slice(1)];

  // 附件字段被改：字节数 / 扩展名 / 新增字段。
  assert.equal(isUntouchedLegacyDemoMessages(editAttachment(m => ({
    ...m, attachments: [{ ...m.attachments[0], size: 12345 }],
  })), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(editAttachment(m => ({
    ...m, attachments: [{ ...m.attachments[0], extension: "docx" }],
  })), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(editAttachment(m => ({
    ...m, attachments: [{ ...m.attachments[0], tag: "重要" }],
  })), legacyQuarterFiles), false);

  // 产物字段被改：size / extension / 新增字段。
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], size: "9MB" }],
  })), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], extension: "docx" }],
  })), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], note: "用户备注" }],
  })), legacyQuarterFiles), false);

  // 改文案 / 删消息 / 追加消息。
  assert.equal(isUntouchedLegacyDemoMessages([
    { ...userMessage, text: "用户自己改过的需求" }, ...artifactMessages,
  ], legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(legacyQuarterMessages.slice(1), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages([
    ...legacyQuarterMessages, { role: "ai", text: "用户追加" },
  ], legacyQuarterFiles), false);

  // 新种子（每条产物一轮对话）不会被误判成第 1 代老数据。
  const seed = buildDemoLibrarySources(legacyQuarterFiles);
  assert.equal(isUntouchedLegacyDemoMessages(seed.conversations[0].messages, legacyQuarterFiles), false);
});

test("归一化只认历史位置与值：产物/消息上新增的运行时字段都算「已修改」", () => {
  const [userMessage, ...artifactMessages] = legacyQuarterMessages;
  const aiMessage = artifactMessages[0];
  const editArtifact = mutate => [userMessage, mutate(aiMessage), ...artifactMessages.slice(1)];
  const editUser = mutate => [mutate(userMessage), aiMessage, ...artifactMessages.slice(1)];

  // 产物上新增 previewUrl / needsTypewriter：历史产物只有 id/name/extension/size，
  // 这两个字段不是那一步写的，不能被「见了名字就丢」的归一化掩盖。
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], previewUrl: "blob:http://localhost/1" }],
  })), legacyQuarterFiles), false);
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], needsTypewriter: true }],
  })), legacyQuarterFiles), false);
  // 用户把产物换成一个带预览的图片产物：同样是新增数据，不升级。
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], extension: "png", previewUrl: "blob:http://localhost/2" }],
  })), legacyQuarterFiles), false);

  // 消息层 needsTypewriter：历史流程只写回 false；true 说明不是那一步，保留原任务。
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, needsTypewriter: true,
  })), legacyQuarterFiles), false);
  // 消息层出现 previewUrl 也不在历史位置上，同样算修改。
  assert.equal(isUntouchedLegacyDemoMessages(editArtifact(m => ({
    ...m, previewUrl: "blob:http://localhost/3",
  })), legacyQuarterFiles), false);

  // 反过来：附件上的 file / previewUrl 是历史内存形态、落盘必被剥离，
  // 加上它们和 needsTypewriter: false 仍应认作「未修改」，说明归一化没有一刀切。
  assert.equal(isUntouchedLegacyDemoMessages(editUser(m => ({
    ...m,
    needsTypewriter: false,
    attachments: [{
      ...m.attachments[0],
      file: { name: "项目方案.pdf", size: 3040870 },
      previewUrl: "blob:http://localhost/4",
    }],
  })), legacyQuarterFiles), true);
});

test("第 2 代历史种子：归一化同样不放过产物/消息上新增的运行时字段", () => {
  const source = "季度经营复盘";
  const group = intermediateQuarterFiles;
  const pristine = intermediateQuarterMessages;
  const aiIndex = pristine.findIndex(message => message.artifacts);
  assert.ok(aiIndex >= 0);
  const editAi = mutate => pristine.map((message, i) => i === aiIndex ? mutate(message) : message);

  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], previewUrl: "blob:http://localhost/5" }],
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], needsTypewriter: true }],
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, needsTypewriter: true,
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, previewUrl: "blob:http://localhost/6",
  })), source, group), false);
});

test("第 2 代历史种子（真实执行过程/产物快照）未修改时可以安全升级", () => {
  const source = "季度经营复盘";
  assert.equal(isUntouchedIntermediateDemoMessages(intermediateQuarterMessages, source, intermediateQuarterFiles), true);
  // 点开过任务后补上 needsTypewriter 的落盘形态同样算未修改。
  assert.equal(isUntouchedIntermediateDemoMessages(
    withTypewriterFlags(intermediateQuarterMessages), source, intermediateQuarterFiles,
  ), true);
  // 早期版本用 controlled 而不是 controlledProcess，也是真实落过盘的数据。
  assert.equal(isUntouchedIntermediateDemoMessages(
    intermediateQuarterMessagesWithControlled, source, intermediateQuarterFiles,
  ), true);
  // 表格任务的执行过程多一步，按同一份真实快照识别。
  assert.equal(isUntouchedIntermediateDemoMessages(
    intermediateSheetMessages, "数据看板搭建", intermediateSheetFiles,
  ), true);

  // 新种子（每条产物一轮对话）不会被误判成第 2 代老数据。
  const seed = buildDemoLibrarySources(intermediateQuarterFiles);
  assert.equal(isUntouchedIntermediateDemoMessages(seed.conversations[0].messages, source, intermediateQuarterFiles), false);
});

test("第 2 代历史种子被改动后保留原样", () => {
  const source = "季度经营复盘";
  const group = intermediateQuarterFiles;
  const pristine = intermediateQuarterMessages;
  const editProcess = mutate => pristine.map((message, i) => i === 1 ? mutate(message) : message);

  // 执行过程字段被改：受控标记 / thinking / preset（文案、标题、步骤）/ progress / 多一个字段。
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({ ...m, controlledProcess: false })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({ ...m, thinking: true })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({
    ...m, preset: { ...m.preset, running: "用户改过的执行文案" },
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({
    ...m, preset: { ...m.preset, title: "用户改过的标题" },
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({
    ...m, preset: { ...m.preset, actions: [{ label: "用户新增的步骤", icon: "react-check" }] },
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({
    ...m, preset: { ...m.preset, actions: [{ ...m.preset.actions[0], label: "用户改过的步骤" }] },
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({
    ...m, progress: { shown: 99, batchStart: 99 },
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editProcess(m => ({ ...m, summary: "用户补充" })), source, group), false);

  // 产物字段被改：size / extension / 多一个字段 / 换成用户附件。
  const aiIndex = pristine.findIndex(message => message.artifacts);
  assert.ok(aiIndex >= 0);
  const editAi = mutate => pristine.map((message, i) => i === aiIndex ? mutate(message) : message);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], size: "42MB" }],
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], extension: "xlsx" }],
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, artifacts: [{ ...m.artifacts[0], note: "用户备注" }],
  })), source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(editAi(m => ({
    ...m, attachments: [{ id: "user-att", name: "用户附件.pdf" }],
  })), source, group), false);

  // 改文案 / 删掉一条 AI 回复。
  assert.equal(isUntouchedIntermediateDemoMessages([
    { ...pristine[0], text: "用户改过" }, ...pristine.slice(1),
  ], source, group), false);
  assert.equal(isUntouchedIntermediateDemoMessages(pristine.slice(0, 3), source, group), false);
});

test("files from the same source share one task but still land on different messages", () => {
  const seed = buildDemoLibrarySources([
    { id: "a", name: "甲.pdf", source: "季度经营复盘" },
    { id: "b", name: "乙.pdf", source: "季度经营复盘" },
    { id: "c", name: "丙.pdf", source: "另一个任务" },
  ]);
  assert.equal(seed.conversations.length, 2);
  assert.equal(seed.links.a.conversationId, seed.links.b.conversationId);
  assert.notEqual(seed.links.a.messageIndex, seed.links.b.messageIndex);
  assert.notEqual(seed.links.c.conversationId, seed.links.a.conversationId);
  assert.equal(seed.conversations[0].title, "季度经营复盘");
});

// ── 问题 1：锚点与文件顺序无关 ─────────────────────────────────────────────

test("a file's anchor is stable regardless of file order", () => {
  const forward = buildDemoLibrarySources(files);
  const reversed = buildDemoLibrarySources([...files].reverse());
  for (const file of files) {
    assert.equal(reversed.links[file.id].fileRef, forward.links[file.id].fileRef,
      `${file.name}: anchor must not depend on order`);
    assert.equal(reversed.links[file.id].conversationId, forward.links[file.id].conversationId,
      `${file.name}: task id must not depend on order`);
  }
});

test("a file's anchor is stable when other files are added before it", () => {
  const base = buildDemoLibrarySources(files);
  const shifted = buildDemoLibrarySources([{ id: "0", name: "前置.pdf", source: "季度经营复盘" }, ...files]);
  for (const file of files) {
    assert.equal(shifted.links[file.id].fileRef, base.links[file.id].fileRef,
      `${file.name}: adding a file must not change the anchor`);
  }
  // 顺序变化后仍能用旧关联定位（锚点未变）
  const result = resolveLibraryFileLocation({
    fileId: "2",
    links: base.links,
    conversations: shifted.conversations,
  });
  assert.equal(result.kind, "found");
  assert.equal(result.fileRef, base.links["2"].fileRef);
});

// ── 问题 2：任务 id 安全复用，不覆盖用户任务 ───────────────────────────────

test("demo task ids are reused from existing links for the same source", () => {
  const first = buildDemoLibrarySources(files);
  const again = buildDemoLibrarySources(files, { existingLinks: first.links });
  for (const conversation of first.conversations) {
    const match = again.conversations.find(item => item.key === conversation.key);
    assert.ok(match, `missing regenerated task for ${conversation.key}`);
    assert.equal(match.id, conversation.id, `task id for ${conversation.key} must be reused`);
  }
});

test("demo task ids are reused even when the same ids also appear in reservedIds", () => {
  const first = buildDemoLibrarySources(files);
  const firstIds = first.conversations.map(item => item.id);
  // 把示例任务自己的 id 也当作 reservedIds 传进去：身份一致时应复用，而不是换新 id。
  const again = buildDemoLibrarySources(files, { existingLinks: first.links, reservedIds: firstIds });
  for (const conversation of first.conversations) {
    const match = again.conversations.find(item => item.key === conversation.key);
    assert.equal(match.id, conversation.id, `same-source task id must be reused, not reallocated`);
  }
});

test("unrelated reserved (user) task ids are avoided and never overwritten", () => {
  const reserved = [101, 102, 103, 104, 105];
  const seed = buildDemoLibrarySources(files, { reservedIds: reserved });
  for (const id of reserved) {
    assert.ok(seed.conversations.every(item => item.id !== id), `must not reuse user task id ${id}`);
  }
});

test("a stable id already owned by a different source is not overwritten", () => {
  const stable = demoTaskStableId("季度经营复盘");
  const foreign = {
    conversationId: stable,
    conversationKey: "完全不同的来源",
    fileRef: "other-ref",
    messageIndex: 0,
  };
  const seed = buildDemoLibrarySources(
    [{ id: "1", name: "项目方案.pdf", source: "季度经营复盘" }],
    { existingLinks: { other: foreign } },
  );
  assert.notEqual(seed.links["1"].conversationId, stable, "must probe away from a foreign-owned id");
});

// ── 问题 3：演示数据符合项目真实类型 ───────────────────────────────────────

test("each library file is one user request → one process → one AI delivery (no orphan AI replies)", () => {
  const seed = buildDemoLibrarySources(files);
  const grouped = new Map(seed.conversations.map(item => [item.key, item]));
  const bySource = new Map();
  for (const file of files) {
    const list = bySource.get(file.source) ?? [];
    list.push(file);
    bySource.set(file.source, list);
  }
  for (const [source, taskFiles] of bySource) {
    const conversation = grouped.get(source);
    assert.ok(conversation, `missing task for ${source}`);
    const messages = conversation.messages;
    assert.equal(messages.length, taskFiles.length * 3, "exactly three messages per file");
    for (const [round, file] of taskFiles.entries()) {
      const [user, process, ai] = messages.slice(round * 3, round * 3 + 3);
      assert.equal(user.role, "user");
      assert.match(user.text, new RegExp(file.name.replace(".", "\\.")),
        "each AI reply must be preceded by a user request naming that file");
      assert.equal(process.role, "process");
      assert.equal(process.thinking, false);
      assert.equal(process.instant, true);
      assert.equal(process.controlledProcess, true);
      assert.ok(process.preset.actions.length >= 4, "process should show concrete mock steps");
      assert.equal(process.progress.shown, process.preset.actions.length);
      assert.ok(process.preset.actions.some(action => action.label.includes(file.name)),
        "process steps must relate to the actual deliverable");
      assert.equal(ai.role, "ai");
      assert.equal(ai.instant, true);
      assert.equal(ai.artifacts?.length, 1);
      assert.equal(ai.artifacts[0].name, file.name);
    }
    // 绝不允许出现没有前置用户需求的 AI 回复
    messages.forEach((message, index) => {
      if (message.role === "ai") assert.equal(messages[index - 2]?.role, "user");
    });
  }
});

test("demo artifacts are real TaskArtifact-shaped", () => {
  const seed = buildDemoLibrarySources(files);
  const artifacts = seed.conversations.flatMap(item => item.messages.flatMap(message => message.artifacts ?? []));
  assert.ok(artifacts.length > 0, "seed should include AI artifacts");
  const allowed = new Set(["pdf", "docx", "xlsx", "pptx", "html", "eml", "msg", "md", "png", "jpeg"]);
  for (const artifact of artifacts) {
    assert.equal(typeof artifact.id, "string");
    assert.equal(typeof artifact.name, "string");
    assert.ok(allowed.has(artifact.extension), `unexpected extension ${artifact.extension}`);
    assert.equal(typeof artifact.size, "string");
  }
});

test("demo messages are real Message-shaped", () => {
  const seed = buildDemoLibrarySources(files);
  for (const conversation of seed.conversations) {
    for (const message of conversation.messages) {
      assert.ok(["user", "ai", "process", "result"].includes(message.role));
      assert.equal(typeof message.text, "string");
    }
  }
});

// ── 问题 1：不依赖下标，前面消息增删后仍能定位 ──────────────────────────────

test("locating survives messages inserted before the target", () => {
  const seed = buildDemoLibrarySources(files);
  const link = seed.links["2"];
  const oldConversation = seed.conversations.find(item => item.id === link.conversationId);
  const shifted = seed.conversations.map(item => item.id === link.conversationId
    ? {
      ...item,
      messages: [
        { role: "user", text: "新增的一条消息" },
        { role: "ai", text: "又新增的一条消息" },
        ...item.messages,
      ],
    }
    : item);

  const result = resolveLibraryFileLocation({ fileId: "2", links: seed.links, conversations: shifted });
  assert.equal(result.kind, "found");
  assert.equal(result.messageIndex, oldConversation.messages.length + 1, "should follow the ref to its new index");
  assert.equal(result.fileRef, link.fileRef);
  assert.notEqual(result.messageIndex, link.messageIndex);
});

test("locating survives messages deleted before the target", () => {
  const seed = buildDemoLibrarySources(files);
  const link = seed.links["2"];
  const withFiller = seed.conversations.map(item => item.id === link.conversationId
    ? { ...item, messages: [{ role: "user", text: "稍后被删除的消息" }, ...item.messages] }
    : item);
  const removed = withFiller.map(item => item.id === link.conversationId
    ? { ...item, messages: item.messages.slice(1) }
    : item);

  const result = resolveLibraryFileLocation({ fileId: "2", links: seed.links, conversations: removed });
  assert.equal(result.kind, "found");
  assert.equal(result.fileRef, link.fileRef);
  assert.equal(result.messageIndex, link.messageIndex);
});

// ── 定位只认 AI 产物，绝不跳到用户上传消息 ─────────────────────────────────

test("all demo files resolve to their AI artifact messages", () => {
  const seed = buildDemoLibrarySources(files);
  for (const file of files) {
    const result = resolveLibraryFileLocation({
      fileId: file.id,
      links: seed.links,
      conversations: seed.conversations,
    });
    assert.equal(result.kind, "found", `${file.name} should resolve to its AI artifact`);
  }
});

test("a legacy link still pointing at a user attachment never resolves to the user message", () => {
  const link = { conversationId: 7, fileRef: "att-old", messageIndex: 0 };
  const conversations = [{
    id: 7,
    messages: [
      { role: "user", text: "上传文件", attachments: [{ id: "att-old", name: "旧文件.pdf" }] },
      { role: "ai", text: "无关回复", artifacts: [{ id: "other", name: "别的.pdf" }] },
    ],
  }];
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "f", links: { f: link }, conversations }), {
    kind: "missing",
    reason: "unsafe-legacy-link",
  });
  // 用户消息里即使挂了 artifacts，也不能作为定位目标
  const onUserArtifact = [{
    id: 7,
    messages: [{ role: "user", text: "上传", artifacts: [{ id: "att-old" }] }],
  }];
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "f", links: { f: link }, conversations: onUserArtifact }), {
    kind: "missing",
    reason: "unsafe-legacy-link",
  });
  // 只有产物确实出现在 AI 回复里才算命中
  const upgraded = [{
    id: 7,
    messages: [...conversations[0].messages, { role: "ai", text: "已生成", artifacts: [{ id: "att-old" }] }],
  }];
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "f", links: { f: link }, conversations: upgraded }), {
    kind: "found", conversationId: 7, messageIndex: 2, fileRef: "att-old",
  });
});

test("a real result-role AI reply with an artifact resolves too", () => {
  const links = { f: { conversationId: 8, fileRef: "ppt-1", messageIndex: 1 } };
  const conversations = [{ id: 8, messages: [
    { role: "user", text: "做PPT" },
    { role: "result", text: "", artifacts: [{ id: "ppt-1", name: "演示.pptx" }] },
  ] }];
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "f", links, conversations }), {
    kind: "found", conversationId: 8, messageIndex: 1, fileRef: "ppt-1",
  });
});

test("real-mode AI artifact source is written from the artifact ref and survives refresh", () => {
  const shared = new Map();
  const storage = memoryStorage(shared);
  const aiMessage = {
    role: "ai",
    text: "已生成合同审阅报告",
    artifacts: [{ id: "artifact-real-1", name: "合同审阅报告.pdf", extension: "pdf", size: "1MB" }],
  };
  const written = recordRealArtifactSource(storage, {
    fileId: "artifact-real-1",
    conversationId: 42,
    messageIndex: 3,
    message: aiMessage,
    artifactId: "artifact-real-1",
  });
  assert.deepEqual(okLinks(written)["artifact-real-1"], {
    conversationId: 42,
    fileRef: "artifact-real-1",
    messageIndex: 3,
  });

  // 刷新后仅凭 fileId + 落盘关联仍定位到那条 AI 消息
  const afterRefresh = memoryStorage(shared);
  const links = okLinks(loadSourceLinks(false, afterRefresh));
  const conversations = [{ id: 42, messages: [{ role: "user", text: "帮我审阅合同" }, aiMessage] }];
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "artifact-real-1", links, conversations }), {
    kind: "found",
    conversationId: 42,
    messageIndex: 1,
    fileRef: "artifact-real-1",
  });
});

test("real-mode link writing refuses user attachments and missing artifacts", () => {
  const storage = memoryStorage();
  const userMessage = {
    role: "user",
    text: "上传文件",
    attachments: [{ id: "att-real-1", name: "合同.pdf" }],
  };
  assert.deepEqual(recordRealArtifactSource(storage, {
    fileId: "att-real-1",
    conversationId: 42,
    messageIndex: 1,
    message: userMessage,
    artifactId: "att-real-1",
  }), { ok: false, error: "invalid-link" });
  assert.equal(storage.getItem(sourceLinksKey(false)), null, "nothing should be written for an attachment");

  assert.deepEqual(recordRealArtifactSource(storage, {
    fileId: "ghost",
    conversationId: 42,
    messageIndex: 0,
    message: undefined,
    artifactId: "ghost",
  }), { ok: false, error: "invalid-link" });
});

test("collectMessageFileRefs reads artifacts and attachments together", () => {
  const refs = collectMessageFileRefs({
    artifacts: [{ id: "a1", name: "A.pdf" }],
    attachments: [{ id: "t1", name: "B.docx" }],
  });
  assert.deepEqual(refs, [
    { ref: "a1", name: "A.pdf", kind: "artifact" },
    { ref: "t1", name: "B.docx", kind: "attachment" },
  ]);
  assert.deepEqual(collectMessageFileRefs(undefined), []);
});

// ── 来源缺失 / 已删除 ────────────────────────────────────────────────────────

test("a deleted source conversation never resolves to another task", () => {
  const seed = buildDemoLibrarySources(files);
  const withoutOneTask = seed.conversations.filter(item => item.id !== seed.links["2"].conversationId);
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "2", links: seed.links, conversations: withoutOneTask }), {
    kind: "missing",
    reason: "conversation-deleted",
  });
  assert.deepEqual(resolveLibraryFileLocation({
    fileId: "2",
    links: seed.links,
    conversations: [{ id: 999, messages: [{ artifacts: [{ id: seed.links["2"].fileRef }] }] }],
  }), { kind: "missing", reason: "conversation-deleted" });
});

test("a removed file ref reports message-deleted instead of a neighbouring message", () => {
  const seed = buildDemoLibrarySources(files);
  const link = seed.links["2"];
  const stripped = seed.conversations.map(item => item.id === link.conversationId
    ? {
      ...item,
      messages: item.messages.map(message => ({
        ...message,
        artifacts: (message.artifacts ?? []).filter(artifact => artifact.id !== link.fileRef),
        attachments: (message.attachments ?? []).filter(attachment => attachment.id !== link.fileRef),
      })),
    }
    : item);
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "2", links: seed.links, conversations: stripped }), {
    kind: "missing",
    reason: "message-deleted",
  });
});

test("a file without a source link reports no-source in both modes", () => {
  for (const demo of [true, false]) {
    const storage = memoryStorage();
    const links = okLinks(loadSourceLinks(demo, storage));
    assert.deepEqual(resolveLibraryFileLocation({ fileId: "unknown", links, conversations: [] }), {
      kind: "missing",
      reason: "no-source",
    });
  }
});

test("removing a link makes the file report no-source", () => {
  const storage = memoryStorage();
  const seed = buildDemoLibrarySources(files);
  assert.equal(saveSourceLinks(true, storage, seed.links).ok, true);
  const links = okLinks(removeSourceLink(true, storage, "2"));
  assert.equal(links["2"], undefined);
  assert.deepEqual(resolveLibraryFileLocation({ fileId: "2", links, conversations: seed.conversations }), {
    kind: "missing",
    reason: "no-source",
  });
});

test("failure reasons produce explicit user-facing text", () => {
  assert.equal(libraryLocateFailureText("no-source"), "该文件没有关联的消息");
  assert.equal(libraryLocateFailureText("conversation-deleted"), "来源任务已删除，无法定位");
  assert.equal(libraryLocateFailureText("message-deleted"), "来源消息已删除，无法定位");
  assert.match(libraryLocateFailureText("unsafe-legacy-link"), /旧版用户上传记录/);
});

// ── 刷新与模式隔离 ──────────────────────────────────────────────────────────

test("links survive a refresh in both modes", () => {
  for (const demo of [true, false]) {
    const shared = new Map();
    const beforeRefresh = memoryStorage(shared);
    const seed = buildDemoLibrarySources(files);
    assert.equal(saveSourceLinks(demo, beforeRefresh, seed.links).ok, true);

    const afterRefresh = memoryStorage(shared);
    const links = okLinks(loadSourceLinks(demo, afterRefresh));
    assert.deepEqual(links, seed.links);
    assert.equal(resolveLibraryFileLocation({ fileId: "2", links, conversations: seed.conversations }).kind, "found");
  }
});

test("demo and real links are stored under separate keys and never mix", () => {
  const storage = memoryStorage();
  const demoLink = { conversationId: 920001, conversationKey: "demo", fileRef: "a", messageIndex: 1 };
  const realLink = { conversationId: 7, conversationKey: "real", fileRef: "b", messageIndex: 2 };

  assert.equal(setSourceLink(true, storage, "shared-file-id", demoLink).ok, true);
  assert.equal(setSourceLink(false, storage, "shared-file-id", realLink).ok, true);

  assert.notEqual(sourceLinksKey(true), sourceLinksKey(false));
  assert.ok(sourceLinksKey(true).startsWith("bluecloud.demo."));
  assert.deepEqual(okLinks(loadSourceLinks(true, storage))["shared-file-id"], demoLink);
  assert.deepEqual(okLinks(loadSourceLinks(false, storage))["shared-file-id"], realLink);

  assert.equal(removeSourceLink(true, storage, "shared-file-id").ok, true);
  assert.equal(okLinks(loadSourceLinks(true, storage))["shared-file-id"], undefined);
  assert.deepEqual(okLinks(loadSourceLinks(false, storage))["shared-file-id"], realLink);
});

// ── 问题 4：读写失败与损坏明确报错，不覆盖原有数据 ──────────────────────────

test("corrupted data is reported and never overwritten", () => {
  const storage = memoryStorage();
  const key = sourceLinksKey(false);
  const raw = "{not json";
  storage.setItem(key, raw);

  assert.deepEqual(loadSourceLinks(false, storage), { ok: false, error: "corrupted-data" });

  const attempted = setSourceLink(false, storage, "file", {
    conversationId: 1, conversationKey: "x", fileRef: "a", messageIndex: 0,
  });
  assert.deepEqual(attempted, { ok: false, error: "corrupted-data" });
  assert.equal(storage.getItem(key), raw, "original damaged data must stay untouched");

  const removed = removeSourceLink(false, storage, "file");
  assert.deepEqual(removed, { ok: false, error: "corrupted-data" });
  assert.equal(storage.getItem(key), raw);
});

test("a malformed entry among valid ones counts as corrupted, not partial success", () => {
  const storage = memoryStorage();
  storage.setItem(sourceLinksKey(false), JSON.stringify({
    good: { conversationId: 1, conversationKey: "x", fileRef: "a", messageIndex: 0 },
    bad: { conversationId: 1, messageIndex: 2 },
  }));
  assert.deepEqual(loadSourceLinks(false, storage), { ok: false, error: "corrupted-data" });
});

test("read and write failures are reported explicitly", () => {
  const badRead = {
    getItem() { throw new Error("denied"); },
    setItem() {},
    removeItem() {},
  };
  assert.deepEqual(loadSourceLinks(false, badRead), { ok: false, error: "storage-read-failed" });

  const badWrite = {
    getItem() { return null; },
    setItem() { throw new Error("quota"); },
    removeItem() {},
  };
  const link = { conversationId: 1, conversationKey: "x", fileRef: "a", messageIndex: 0 };
  assert.deepEqual(setSourceLink(false, badWrite, "file", link), { ok: false, error: "storage-write-failed" });
  assert.deepEqual(saveSourceLinks(false, badWrite, { file: link }), { ok: false, error: "storage-write-failed" });
});

test("invalid links are rejected before any write", () => {
  const storage = memoryStorage();
  const invalid = { conversationId: 1, messageIndex: -1, fileRef: "a" };
  assert.deepEqual(setSourceLink(false, storage, "file", invalid), { ok: false, error: "invalid-link" });
  assert.equal(storage.getItem(sourceLinksKey(false)), null, "nothing should be written");
});

test("error codes produce explicit user-facing text", () => {
  assert.equal(sourceLinkErrorText("storage-read-failed"), "读取来源关联失败，请稍后重试");
  assert.equal(sourceLinkErrorText("storage-write-failed"), "保存来源关联失败，原有数据未改动");
  assert.equal(sourceLinkErrorText("corrupted-data"), "来源关联数据已损坏，未覆盖原有数据");
  assert.equal(sourceLinkErrorText("invalid-link"), "来源关联无效，未写入");
});
