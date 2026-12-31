import { cloudProjectsForLoad } from "./projects/cloud-projects";
import { cloudAutomationForLoad } from "./automation/cloud-automation";
import { cloudConversationAccount, cloudHistoryForLoad } from "./chat/cloud-conversations";
import type { ChatAttachment } from "./components/attachment-tray";
import { toast } from "./toast";
import type { AutomationTask } from "./components/automation/types";
import type { HistoryItem } from "./chat/types";
import type { ProjectItem } from "./projects/types";
import { DEMO_WORKBENCH_TASKS } from "./workbench/demo-workbench-data.ts";
import { SIDEBAR_DEMO_PROJECTS } from "./sidebar/demo-seed";
import {
  getDemoMode, loadJSON, loadStoredList, saveDemoSeed, saveJSON, scopedKeyFor, modeStorage, modeSeedStorage,
  createDemoApprovalTask, createDemoIntentTasks, restoreLegacyDemoIntentSeed, DEMO_AUTOMATION_TASKS,
  DEMO_SEED_VERSION, DEMO_TASKS,
} from "./mode-data.ts";
import { createDemoConnectorTask } from "./chat/connector-request.ts";
import { withDemoSendTimes } from "./chat/demo-message-times.ts";
import { withKnownDemoPresetDurations } from "./chat/demo-preset-duration.ts";
import { DEMO_RESULT_SEED_VERSION, insertDemoResultTasks, upgradeDemoResultTasks } from "./chat/demo-result-tasks.ts";
import { ensureDemoAutomationSources, resetDemoAutomationSources } from "./automation/demo-source.ts";
import { isDemoArtifactBundle, isDemoBundleFile } from "./components/library-example-seeds";
import { makeExampleFiles } from "./components/library-example-files";
import {
  buildDemoLibrarySources, isUntouchedIntermediateDemoMessages, isUntouchedLegacyDemoMessages, isUntouchedCurrentDemoMessages,
  loadSourceLinks, saveSourceLinks, sourceLinkErrorText,
} from "./components/library-locate";
import { toStoredProjects, fromStoredProjects } from "./projects/project-file-persistence.ts";
import type { StoredProjectItem } from "./projects/project-file-persistence.ts";

// 首屏在布局阶段读取快照，此时 Toaster 还没有订阅消息。仅推迟错误提示，
// 存储写入和失败回滚仍同步完成，避免切换模式时读到中间状态。
function reportDemoLoadError(message: string, options: { id: string }) {
  window.setTimeout(() => {
    if (getDemoMode()) toast.error(message, options);
  }, 0);
}

// 持久化前把不可序列化的 Blob / File / 临时 URL 剥掉：刷新恢复后附件仍按元信息展示，
// 不会把 File 对象序列化成 {} 污染历史数据。真实上传的文件只在内存里，本就不跨刷新。
function stripBlobFromAttachment(attachment: ChatAttachment): ChatAttachment {
  const { file: _file, previewUrl: _previewUrl, ...rest } = attachment;
  return rest as unknown as ChatAttachment;
}

export function sanitizeConversationsForPersist(conversations: HistoryItem[]): HistoryItem[] {
  return conversations.map(item => ({
    ...item,
    messages: item.messages.map(message => (
      message.attachments?.length
        ? { ...message, attachments: message.attachments.map(stripBlobFromAttachment) }
        : message
    )),
  }));
}

// 刷新加载：需要服务端核验的非确定审批不能仅凭 localStorage 永久可信。
// pending / submitted / verifying / 网络或结构失败 / 执行中 / 结果未知 / 记录丢失，
// 以及已处理但 outcome 未知（或旧数据缺 outcome）都必须在加载时重新只读核验；
// 核验前统一降级成 verifying（不渲染审批卡、侧栏也不再算"待确认"）。
// submitted（决定已提交、同批工具尚未执行）是非确定中间态，刷新后必须重新查询，
// 因为它可能已经随同批完成而变成 consumed+真实结果，绝不能凭旧值恢复按钮或说成结果未知。
// 已明确终态（已执行 / 未执行 / 已过期）保持原样，不重复请求。
function approvalNeedsServerVerification(approval: import("./chat/types").ApprovalMessage): boolean {
  // 本地审批刷新后保留 pending，由批准时重新核对目标。
  if (approval.local || approval.demo) return false;
  if (["pending", "submitted", "verifying", "verify_failed", "in_progress", "unknown", "unavailable"].includes(approval.status)) return true;
  if (approval.status === "consumed") return approval.outcome !== "executed" && approval.outcome !== "not_executed";
  return false;
}

function markStoredApprovalsVerifying(conversations: HistoryItem[]): HistoryItem[] {
  return conversations.map(item => ({
    ...item,
    messages: item.messages.map(message => (
      message.approval && approvalNeedsServerVerification(message.approval)
        ? { ...message, approval: { ...message.approval, status: "verifying" as const, submitting: false } }
        : message
    )),
  }));
}

// 资料库示例文件 → 模拟来源任务的种子 / 老数据升级。
// 一致性口径：任务列表与来源关联两处写入任一失败，就回滚到写入前的任务文本并明确提示，
// 绝不留下「关联指向不存在任务」或「任务存在但没有关联」的中间状态。
// 已有链接时尊重用户操作：删掉的任务/消息不复活，用户改过的任务消息不覆盖。
function ensureDemoLibrarySources(conversations: HistoryItem[]): HistoryItem[] {
  const read = loadSourceLinks(true, modeStorage);
  if (!read.ok) {
    reportDemoLoadError(sourceLinkErrorText(read.error), { id: "library-source-link" });
    return conversations;
  }

  const files = makeExampleFiles().map(({ id, name, source, size, legacySize }) => ({ id, name, source, size, legacySize }));
  const built = buildDemoLibrarySources(files, {
    existingLinks: read.links,
    reservedIds: conversations.map(item => item.id),
  });
  const byId = new Map(conversations.map(item => [item.id, item]));
  const sources = new Set(files.map(file => file.source));
  const nextLinks = { ...read.links };
  let nextConversations = conversations;

  if (Object.keys(read.links).length === 0) {
    // 首次种子：只补不存在的任务；已有同 id 任务绝不覆盖。
    const additions = built.conversations
      .filter(item => !byId.has(item.id))
      .map<HistoryItem>(item => ({ id: item.id, title: item.title, messages: item.messages, createdAt: Date.now() }));
    if (additions.length) nextConversations = [...conversations, ...additions];
    Object.assign(nextLinks, built.links);
  } else {
    // 老数据升级：兼容两代旧种子——① 每条文件一条 user/ai 消息；② 一条需求+过程+N 条连续 AI 回复。
    // 只有逐条与旧种子完全一致（用户没增删没改）的任务才换成新对话，链接沿用原任务 id 与锚点。
    // 用户改过 / 删过消息的任务一律不碰：不覆盖、不补回、不伪造 AI 回复、不复活已删内容；
    // 残留的用户附件关联保持原样，定位解析会明确提示「旧版用户上传记录」，绝不跳到用户消息。
    for (const builtTask of built.conversations) {
      if (!sources.has(builtTask.key)) continue;
      const current = byId.get(builtTask.id);
      if (!current) continue;
      // The 2/3/8-file turn didn't exist in these historical versions.
      // Compare against only the original seed list, never the added files.
      const groupFiles = files.filter(file => file.source === builtTask.key && !isDemoBundleFile(file.source,file.name));
      if (!groupFiles.length) continue;

      // 未改动的旧任务才升级；其它情况（用户改过、删过、新增过消息）一律保留原样。
      const untouched = current.messages.some(message => message.role === "process")
        ? isUntouchedIntermediateDemoMessages(current.messages, builtTask.key, groupFiles)
        : isUntouchedLegacyDemoMessages(current.messages, groupFiles);
      if (!untouched) continue;
      nextConversations = nextConversations.map(item => item.id === current.id
        ? { ...item, messages: builtTask.messages.slice(0,groupFiles.length*3) }
        : item);
      for (const file of groupFiles) if (built.links[file.id]) nextLinks[file.id] = built.links[file.id];
    }
  }

  // The two new mail samples extend an existing source conversation on an
  // already-seeded browser. Never recreate a deleted task, never move an old
  // anchor, and never restore a deleted mail after this migration has run.
  const mailSeedKey = scopedKeyFor(true, "bluecloud.demoMailSourceSeededV1");
  const needsMailSeed = !loadJSON<boolean>(mailSeedKey);
  if (needsMailSeed && Object.keys(read.links).length > 0) {
    const contract = nextLinks["example-file:合同.pdf"];
    const task = contract && nextConversations.find(item => item.id === contract.conversationId);
    const originalArtifactExists = task?.messages.some(message => message.role === "ai"
      && message.artifacts?.some(artifact => artifact.id === contract.fileRef));
    const rebuilt = contract && built.conversations.find(item => item.id === contract.conversationId && item.key === contract.conversationKey);
    if (task && originalArtifactExists && rebuilt) {
      const appended = [...task.messages];
      for (const name of ["合同审阅邮件.eml", "合同审阅来函.msg"]) {
        const fileId = `example-file:${name}`;
        if (nextLinks[fileId]) continue;
        const link = built.links[fileId];
        if (!link || link.conversationId !== task.id) continue;
        // A pre-existing matching AI card may come from a partial older
        // migration; reuse its actual index rather than adding it twice.
        const existing = appended.findIndex(message => message.role === "ai"
          && message.artifacts?.some(artifact => artifact.id === link.fileRef));
        if (existing >= 0) { nextLinks[fileId] = { ...link, messageIndex: existing }; continue; }
        const triplet = rebuilt.messages.slice(link.messageIndex - 2, link.messageIndex + 1);
        if (triplet.length !== 3 || triplet[2]?.role !== "ai" || !triplet[2].artifacts?.some(artifact => artifact.id === link.fileRef)) continue;
        const messageIndex = appended.length + 2;
        appended.push(...triplet);
        nextLinks[fileId] = { ...link, messageIndex };
      }
      if (appended.length !== task.messages.length) {
        nextConversations = nextConversations.map(item => item.id === task.id ? { ...item, messages: appended } : item);
      }
    }
  }
  // Append the newly introduced bundle turns to existing sample tasks once. Existing
  // tasks, user edits and previously deleted sample messages are never rebuilt.
  const bundleSeedKey = scopedKeyFor(true, "bluecloud.demoArtifactBundleSeededV1");
  const needsBundleSeed = !loadJSON<boolean>(bundleSeedKey);
  if (needsBundleSeed && Object.keys(read.links).length > 0) {
    for (const task of built.conversations.filter(item => isDemoArtifactBundle(item.key))) {
      const bundleFiles = files.filter(file => file.source === task.key && isDemoBundleFile(file.source, file.name));
      const originalFiles = files.filter(file => file.source === task.key && !isDemoBundleFile(file.source, file.name));
      if (bundleFiles.some(file => nextLinks[file.id]) || !bundleFiles.length) continue;
      const original = originalFiles.map(file => nextLinks[file.id]).find(link => link?.conversationId === task.id);
      const current = original && nextConversations.find(item => item.id === original.conversationId);
      if (!current || !current.messages.some(message => message.artifacts?.some(artifact => artifact.id === original.fileRef))) continue;
      const originalMessages = task.messages.slice(0, originalFiles.length * 3);
      // The previous per-file seed also existed before real demo bytes were
      // connected, with the exact legacy display sizes. Recognize that known
      // historical shape without rewriting its metadata or accepting edits.
      const legacySizes = new Map(originalFiles.filter(file=>file.legacySize).map(file=>[built.links[file.id]?.fileRef,file.legacySize!]));
      const withOriginalSizes = originalMessages.map(message => message.artifacts
        ? { ...message, artifacts: message.artifacts.map(artifact => ({ ...artifact,size:legacySizes.get(artifact.id)??artifact.size })) }
        : message);
      if (!isUntouchedCurrentDemoMessages(current.messages, originalMessages)
        && !isUntouchedCurrentDemoMessages(current.messages, withOriginalSizes)) continue;
      const messageIndex = built.links[bundleFiles[0].id].messageIndex;
      const triplet = task.messages.slice(messageIndex - 2, messageIndex + 1);
      if (triplet.length !== 3 || triplet[2].artifacts?.length !== bundleFiles.length) continue;
      nextConversations = nextConversations.map(item => item.id === current.id
        ? { ...item, messages: [...item.messages, ...triplet] } : item);
      for (const file of bundleFiles) nextLinks[file.id] = { ...built.links[file.id], messageIndex: current.messages.length + 2 };
    }
  }
  const tasksChanged = nextConversations !== conversations;
  const linksChanged = JSON.stringify(nextLinks) !== JSON.stringify(read.links);
  if (!tasksChanged && !linksChanged) {
    if (needsMailSeed) saveDemoSeed(mailSeedKey, true);
    if (needsBundleSeed) saveDemoSeed(bundleSeedKey, true);
    return withKnownDemoPresetDurations(conversations, built.conversations);
  }

  const conversationsKey = scopedKeyFor(true, APP_CONVERSATIONS_KEY);
  let originalRaw: string | null = null;
  try {
    originalRaw = modeStorage.getItem(conversationsKey);
  } catch {
    // 读不到原值就不能安全回滚：两处都不要写。
    reportDemoLoadError("读取演示任务失败，资料库来源未初始化", { id: "library-source-link" });
    return conversations;
  }

  // 先落任务，再落关联：关联不会先于任务出现。
  // 这里跑的是种子注入/升级，属于初始 mock 基线，写进 localStorage 供刷新回退读；
  // 用户后续上传文件等来源关联走 saveSourceLinks(true, modeStorage, ...)，只写内存。
  if (tasksChanged && !saveDemoSeed(conversationsKey, nextConversations)) {
    reportDemoLoadError("演示任务保存失败，资料库来源未初始化", { id: "library-source-link" });
    return conversations;
  }
  const written = saveSourceLinks(true, modeSeedStorage, nextLinks);
  if (!written.ok) {
    // 回滚任务文本，确保不留孤儿任务；关联写入在 saveSourceLinks 内已失败即未改动。
    // 种子基线（localStorage）和内存一起回滚，否则刷新后会读到写了一半的基线。
    let restored = true;
    try {
      if (originalRaw === null) {
        modeStorage.removeItem(conversationsKey);
        window.localStorage.removeItem(conversationsKey);
      } else {
        modeSeedStorage.setItem(conversationsKey, originalRaw);
      }
    } catch {
      restored = false;
    }
    reportDemoLoadError(restored
      ? `${sourceLinkErrorText(written.error)}，资料库来源未初始化`
      : "保存来源关联失败，且演示任务回滚失败，请刷新后重试", { id: "library-source-link" });
    return conversations;
  }
  if (needsMailSeed) saveDemoSeed(mailSeedKey, true);
  if (needsBundleSeed) saveDemoSeed(bundleSeedKey, true);
  return withKnownDemoPresetDurations(nextConversations, built.conversations);
}

// 会话/项目数据的存储键（真实模式用原名；演示模式由 scopedKeyFor 加前缀）。
export const APP_CONVERSATIONS_KEY = "bluecloud.app.conversations";
export const APP_PROJECTS_KEY = "bluecloud.app.projects";

export const APP_AUTOMATION_KEY = "bluecloud.app.automation";
// 演示种子版本号也按模式隔离存放：真实模式不读也不写。
const APP_DEMO_SEED_VERSION_KEY = "bluecloud.app.demoSeedVersion";

export type ModeSnapshot = { conversations: HistoryItem[]; projects: ProjectItem[]; automationTasks: AutomationTask[] };

export function loadModeSnapshot(demo: boolean): ModeSnapshot {
  let conversations = !demo && cloudConversationAccount()
    ? cloudHistoryForLoad() ?? []
    : loadStoredList<HistoryItem>(scopedKeyFor(demo, APP_CONVERSATIONS_KEY));
  const storedProjects = !demo && cloudConversationAccount() ? null : loadStoredList<StoredProjectItem>(scopedKeyFor(demo, APP_PROJECTS_KEY));
  let projects: ProjectItem[] | null = !demo && cloudConversationAccount() ? cloudProjectsForLoad() ?? [] : storedProjects ? fromStoredProjects(storedProjects) : null;
  let automationTasks = !demo && cloudConversationAccount()
    ? cloudAutomationForLoad() ?? []
    : loadStoredList<AutomationTask>(scopedKeyFor(demo, APP_AUTOMATION_KEY));
  // 演示模式没有历史数据时注入种子并立即落盘；之后一律以用户操作结果为准，不重复注入。
  let seedOk = true;
  if (demo && conversations === null) {
    // DEMO_TASKS 在侧栏示例之外还带上了每个演示自动化任务的「创建会话」；
    // DEMO_AUTOMATION_TASKS 的运行记录已指向这些会话里的对应消息。
    conversations = DEMO_TASKS;
    projects = SIDEBAR_DEMO_PROJECTS;
    automationTasks = DEMO_AUTOMATION_TASKS;
    if (!saveDemoSeed(scopedKeyFor(demo, APP_CONVERSATIONS_KEY), conversations)) {
      seedOk = false;
      reportDemoLoadError("演示任务保存失败，资料库来源未初始化", { id: "library-source-link" });
    }
    if (!saveDemoSeed(scopedKeyFor(demo, APP_PROJECTS_KEY), toStoredProjects(projects))) {
      seedOk = false;
      reportDemoLoadError("演示项目保存失败，请稍后重试", { id: "demo-seed-save" });
    }
    if (!saveDemoSeed(scopedKeyFor(demo, APP_AUTOMATION_KEY), automationTasks)) {
      seedOk = false;
      reportDemoLoadError("演示自动化任务保存失败，请稍后重试", { id: "demo-seed-save" });
    }
    // 刚注入的就是当前版本，记下版本号，避免下面的迁移逻辑再重建一遍。
    if (seedOk) saveDemoSeed(scopedKeyFor(demo, APP_DEMO_SEED_VERSION_KEY), DEMO_SEED_VERSION);
  }
  // 演示模式的旧种子数据就地升级，只动 id 命中的预置任务，用户新建的任务不碰：
  // ・版本号一致：补齐缺失的创建会话 / 执行过程 / 图钉落点，并校正占位正文；
  // ・版本号不一致：种子改过版（新增失败 / 未执行三态、结果正文），旧落盘数据里多出来的
  //   成功记录不会被上面的补齐删掉，所以整条预置任务按当前种子重建一次。
  if (demo && seedOk && conversations !== null) {
    const storedSeedVersion = loadJSON<number>(scopedKeyFor(true, APP_DEMO_SEED_VERSION_KEY));
    const outdatedSeed = storedSeedVersion !== DEMO_SEED_VERSION;
    const migrated = outdatedSeed
      ? resetDemoAutomationSources(conversations, automationTasks ?? [], DEMO_AUTOMATION_TASKS)
      : ensureDemoAutomationSources(conversations, automationTasks ?? []);
    if (migrated.changed) {
      conversations = migrated.conversations;
      automationTasks = migrated.tasks;
      if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)
        || !saveDemoSeed(scopedKeyFor(true, APP_AUTOMATION_KEY), automationTasks)) {
        seedOk = false;
        reportDemoLoadError("演示自动化任务升级失败，请刷新后重试", { id: "demo-automation-seed" });
      }
    }
    // 旧版演示数据没有两个 mock 工作台的生成任务：按种子版本一次性补齐（用户删过的不复活）；
    // 已存在的种子任务同步换成最新内容（例如补上模拟执行过程），保留项目归属。
    if (seedOk && outdatedSeed) {
      const current = conversations ?? [];
      const seedById = new Map(DEMO_WORKBENCH_TASKS.map(item => [item.id, item]));
      const existingIds = new Set(current.map(item => item.id));
      const additions = DEMO_WORKBENCH_TASKS.filter(item => !existingIds.has(item.id));
      const refreshed = current.map(item => {
        const seed = seedById.get(item.id);
        return seed ? { ...item, title: seed.title, messages: seed.messages, createdAt: item.createdAt ?? seed.createdAt } : item;
      });
      if (additions.length || refreshed.some((item, index) => item !== current[index])) {
        conversations = [...refreshed, ...additions];
        if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
          seedOk = false;
          reportDemoLoadError("演示工作台任务升级失败，请刷新后重试", { id: "demo-workbench-seed" });
        }
      }
    }
    if (seedOk && outdatedSeed) {
      saveDemoSeed(scopedKeyFor(true, APP_DEMO_SEED_VERSION_KEY), DEMO_SEED_VERSION);
    }
  }
  // 资料库示例文件 → 模拟来源任务：种子/升级本函数内一次性落盘（任务 + 关联）。
  // 初始任务都没写成功时跳过，避免关联指向刷新后不存在的任务。
  if (demo && seedOk) {
    conversations = ensureDemoLibrarySources(conversations ?? []);
  }
  const approvalSeedKey = scopedKeyFor(true, "bluecloud.app.demoApprovalSeeded");
  if (demo && seedOk && !loadJSON<boolean>(approvalSeedKey)) {
    const current = conversations ?? [];
    if (!current.some(item => item.messages.some(message => message.approval?.demo))) {
      const nextId = current.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      conversations = [createDemoApprovalTask(nextId), ...current];
    }
    if (saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) saveDemoSeed(approvalSeedKey, true);
  }
  if (demo && seedOk) {
    const current = conversations ?? [];
    const updated = current.map(item => {
      const approval = item.messages.find(message => message.approval?.demo)?.approval;
      if (!approval) return item;
      return { ...item, messages: item.messages.map(message => message.localDeletionProcess?.id === approval.approvalId
        ? { ...message, summary: "好的，我会先去找这个文件。" } : message) };
    });
    if (updated.some((item, index) => item !== current[index])) {
      conversations = updated;
      if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
        seedOk = false;
        reportDemoLoadError("演示任务保存失败，请刷新后重试", { id: "demo-approval-seed" });
      }
    }
  }
  const intentSeedKey = scopedKeyFor(true, "bluecloud.app.demoIntentSeeded");
  if (demo && seedOk && !loadJSON<boolean>(intentSeedKey)) {
    const current = conversations ?? [];
    const nextId = current.reduce((max, item) => Math.max(max, item.id), 0) + 1;
    const existing = new Set(current.flatMap(item => item.messages.flatMap(message => message.intentConfirmation?.demo ? [message.intentConfirmation.id] : [])));
    const additions = createDemoIntentTasks(nextId, cloudConversationAccount()).filter(item => item.messages.some(message => message.intentConfirmation && !existing.has(message.intentConfirmation.id)));
    conversations = [...additions, ...current];
    if (saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) saveDemoSeed(intentSeedKey, true);
    else reportDemoLoadError("意图确认演示任务保存失败，请刷新后重试", { id: "demo-intent-seed" });
  }
  if (demo && seedOk) {
    const current = conversations ?? [];
    const updated = current.map(item => {
      const index = item.messages.findIndex(message => {
        const group = message.intentConfirmation;
        return group?.demo && group.id === "demo-intent-single" && group.status === "pending"
          && Object.keys(group.answers).length === 0 && group.questions[0]?.allowOther
          && JSON.stringify(group.questions[0].options) === JSON.stringify(["路演", "汇报", "培训", "会议", "庆典"]);
      });
      if (index < 0) return item;
      const messages = [...item.messages];
      const message = messages[index];
      const group = message.intentConfirmation!;
      messages[index] = { ...message, intentConfirmation: { ...group, questions: group.questions.map((question, i) =>
        i === 0 ? { ...question, options: question.options.slice(0, 4) } : question) } };
      return { ...item, messages };
    });
    if (updated.some((item, index) => item !== current[index])) {
      conversations = updated;
      if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
        reportDemoLoadError("意图确认演示任务更新失败，请刷新后重试", { id: "demo-intent-seed" });
      }
    }
  }
  if (demo && seedOk && loadJSON<boolean>(intentSeedKey)) {
    const current = conversations ?? [];
    const owner = cloudConversationAccount();
    const updated = current.map(item => restoreLegacyDemoIntentSeed(item, owner));
    if (updated.some((item, index) => item !== current[index])) {
      conversations = updated;
      if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
        seedOk = false;
        reportDemoLoadError("意图确认演示任务更新失败，请刷新后重试", { id: "demo-intent-seed" });
      }
    }
  }
  // 独立的演示结果种子只在首次进入演示时插入；原三个示例和用户操作不重置。
  const resultSeedKey = scopedKeyFor(true, "bluecloud.app.demoResultSeeded");
  if (demo && seedOk) {
    const version = loadJSON<boolean | number>(resultSeedKey);
    const key = scopedKeyFor(true, APP_CONVERSATIONS_KEY);
    if (!version) {
      conversations = insertDemoResultTasks(conversations ?? []);
      if (saveDemoSeed(key, conversations)) saveDemoSeed(resultSeedKey, DEMO_RESULT_SEED_VERSION);
      else reportDemoLoadError("演示任务保存失败，请刷新后重试", { id: "demo-result-seed" });
    } else if (version === true || version === 1) {
      // 只升级旧的固定种子基线，页面内用户操作仍然只在内存，不因版本迁移写入磁盘。
      try {
        const baseline = JSON.parse(window.localStorage.getItem(key) ?? "null");
        const upgraded = upgradeDemoResultTasks(conversations ?? []);
        const migrated = Array.isArray(baseline) ? upgradeDemoResultTasks(baseline) : baseline;
        const saved = migrated === baseline || saveDemoSeed(key, migrated);
        if (saved && saveJSON(key, upgraded) && saveDemoSeed(resultSeedKey, DEMO_RESULT_SEED_VERSION)) {
          conversations = upgraded;
        } else {
          reportDemoLoadError("演示任务升级失败，请刷新后重试", { id: "demo-result-seed" });
        }
      } catch {
        reportDemoLoadError("演示任务升级失败，请刷新后重试", { id: "demo-result-seed" });
      }
    }
  }
  const connectorSeedKey = scopedKeyFor(true, "bluecloud.app.demoConnectorSeededV3");
  if (demo && seedOk && !loadJSON<boolean>(connectorSeedKey)) {
    const original = conversations ?? [];
    // Only migrate earlier revisions of these exact fixed demo samples.
    const legacyNames = new Set(["连接成功演示", "连接失败演示", "连接应用演示", "连接器连接成功演示", "连接器连接失败演示"]);
    const legacy = original.filter(item => legacyNames.has(item.title)
      && item.messages.some(message => message.connectorRequest?.demo));
    const current = original.filter(item => !legacy.includes(item));
    if (!current.some(item => item.messages.some(message => message.connectorRequest?.demo))) {
      const nextId = legacy[0]?.id ?? (original.reduce((max, item) => Math.max(max, item.id), 0) + 1);
      let insertAt = 0;
      for (let i = 0; i < current.length; i++) {
        if (current[i].messages.some(message => message.approval?.demo || message.intentConfirmation?.demo)
          || ["找出最近一周的邮件", "找文件"].includes(current[i].title)) insertAt = i + 1;
      }
      conversations = [...current.slice(0, insertAt), createDemoConnectorTask(nextId), ...current.slice(insertAt)];
    } else conversations = current;
    if (saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) saveDemoSeed(connectorSeedKey, true);
    else reportDemoLoadError("连接应用演示任务保存失败，请刷新后重试", { id: "demo-connector-seed" });
  }
  // 早于「发送时间」落盘的演示数据不会重新种种子：这里只补缺失的 at（不动正文、
  // 不覆盖用户改过的内容），让已有演示会话的操作栏也能看到时间；真实模式不补。
  if (demo) {
    // 仅精确匹配固定内置样例时补原示例用时。真实会话与无法辨认的旧记录不推算。
    conversations = withKnownDemoPresetDurations(conversations ?? [], DEMO_TASKS);
    conversations = withKnownDemoPresetDurations(conversations, insertDemoResultTasks([]), true);
    conversations = withDemoSendTimes(conversations);
  }
  // 刷新 / 切模式加载的 pending 审批必须先核验服务端状态，不能仅凭本地存储显示按钮。
  conversations = markStoredApprovalsVerifying(conversations ?? []);
  return { conversations: conversations ?? [], projects: projects ?? [], automationTasks: automationTasks ?? [] };
}
