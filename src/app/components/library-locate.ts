// 资料库文件「定位到消息位置」的关联逻辑。
//
// 纯数据层：不依赖 React / DOM 运行时，组件与测试共用同一份判定。
// 两种模式（演示 / 真实）的关联用不同的 localStorage 键，天然隔离。
//
// 设计要点：
// ・定位以「稳定锚点 fileRef」为准，不依赖消息下标；前面消息增删后仍能找到目标消息。
// ・锚点由文件自身 id 派生，与文件顺序、产物/附件类型无关；同一文件锚点永远一致。
// ・锚点同时覆盖 AI 产物 artifacts 与用户消息附件 attachments，接入时用真实消息里的 id。
// ・演示任务 id 由来源文本确定性派生；已有同来源关联时安全复用原 id，并避开用户任务、绝不覆盖。
// ・演示消息使用项目真实类型（Message / ChatAttachment / TaskArtifact），可直接注入真实数据流。
// ・读写失败与数据损坏都明确返回错误，绝不静默当成成功、不覆盖原有数据。

import { demoMessageAt } from "../chat/demo-message-times.ts";
import { isDemoBundleFile } from "./library-example-seeds.ts";
import type { Message, ToolKind } from "../chat/types";
import type { TaskArtifact, TaskArtifactExtension } from "./task-artifacts";

/** 文件 → 来源消息的关联。 */
export type LibrarySourceLink = {
  /** 来源任务（会话）id */
  conversationId: number;
  /** 来源的稳定语义标识（演示模式为来源文本）；用于复用同一来源任务，不参与消息查找 */
  conversationKey?: string;
  /** 写入目标消息的稳定锚点（artifact.id 或 attachment.id） */
  fileRef: string;
  /** 目标消息在下标的快速路径；仅作兼容与兜底，定位优先按 fileRef 搜索 */
  messageIndex: number;
};

export type LibrarySourceLinks = Record<string, LibrarySourceLink>;

/** 原始 localStorage 风格的存储；本模块自己拼带模式前缀的键。 */
export type SourceLinkStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type SourceLinkError =
  | "storage-read-failed"
  | "storage-write-failed"
  | "corrupted-data"
  | "invalid-link";

export type ReadLinksResult =
  | { ok: true; links: LibrarySourceLinks }
  | { ok: false; error: SourceLinkError };

export type WriteLinksResult =
  | { ok: true; links: LibrarySourceLinks }
  | { ok: false; error: SourceLinkError };

// 与 mode-data.ts 的 DEMO_STORAGE_PREFIX 一致；这里不 import 该文件，
// 避免与正在被改动的公共文件产生耦合。
const DEMO_PREFIX = "bluecloud.demo.";
const SOURCE_LINKS_KEY = "bluecloud.library.source-links.v1";

/** 关联的持久化键：演示模式加前缀，真实模式用原始键。 */
export function sourceLinksKey(demo: boolean): string {
  return demo ? `${DEMO_PREFIX}${SOURCE_LINKS_KEY}` : SOURCE_LINKS_KEY;
}

export function sourceLinkErrorText(error: SourceLinkError): string {
  if (error === "storage-read-failed") return "读取来源关联失败，请稍后重试";
  if (error === "storage-write-failed") return "保存来源关联失败，原有数据未改动";
  if (error === "corrupted-data") return "来源关联数据已损坏，未覆盖原有数据";
  return "来源关联无效，未写入";
}

function isValidLink(value: unknown): value is LibrarySourceLink {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const link = value as Record<string, unknown>;
  return typeof link.conversationId === "number" && Number.isFinite(link.conversationId)
    && Number.isInteger(link.messageIndex) && (link.messageIndex as number) >= 0
    && typeof link.fileRef === "string" && link.fileRef.length > 0
    && (link.conversationKey === undefined || typeof link.conversationKey === "string");
}

function parseLinks(raw: string): LibrarySourceLinks | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const result: LibrarySourceLinks = {};
  for (const [fileId, value] of Object.entries(parsed as Record<string, unknown>)) {
    // 任何一条非法都视为整体损坏，不静默丢弃后当成成功。
    if (!isValidLink(value)) return null;
    result[fileId] = value;
  }
  return result;
}

/**
 * 读取当前模式的关联。
 * 损坏数据 / 读取异常都明确返回 ok:false，绝不返回空对象冒充成功。
 */
export function loadSourceLinks(demo: boolean, storage: SourceLinkStorage): ReadLinksResult {
  let raw: string | null = null;
  try {
    raw = storage.getItem(sourceLinksKey(demo));
  } catch {
    return { ok: false, error: "storage-read-failed" };
  }
  if (raw === null) return { ok: true, links: {} };
  const links = parseLinks(raw);
  if (!links) return { ok: false, error: "corrupted-data" };
  return { ok: true, links };
}

/**
 * 覆盖写入当前模式的关联。
 * 若原有数据损坏则拒绝写入（不覆盖），写入异常也返回错误。
 */
export function saveSourceLinks(demo: boolean, storage: SourceLinkStorage, links: LibrarySourceLinks): WriteLinksResult {
  const existing = loadSourceLinks(demo, storage);
  if (!existing.ok) return { ok: false, error: existing.error };
  try {
    storage.setItem(sourceLinksKey(demo), JSON.stringify(links));
  } catch {
    return { ok: false, error: "storage-write-failed" };
  }
  return { ok: true, links };
}

/** 新增或覆盖一条关联；只有读、写都成功时才返回成功，失败时原有数据保持不变。 */
export function setSourceLink(
  demo: boolean,
  storage: SourceLinkStorage,
  fileId: string,
  link: LibrarySourceLink,
): WriteLinksResult {
  if (!isValidLink(link)) return { ok: false, error: "invalid-link" };
  const loaded = loadSourceLinks(demo, storage);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const next = { ...loaded.links, [fileId]: link };
  return saveSourceLinks(demo, storage, next);
}

/** 删除一条关联；读或写失败都返回错误，不假装删除成功。 */
export function removeSourceLink(demo: boolean, storage: SourceLinkStorage, fileId: string): WriteLinksResult {
  const loaded = loadSourceLinks(demo, storage);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  if (!(fileId in loaded.links)) return { ok: true, links: loaded.links };
  const next = { ...loaded.links };
  delete next[fileId];
  return saveSourceLinks(demo, storage, next);
}

// ── 消息里文件锚点的提取：artifacts 与 attachments 分开看 ────────────────────

export type FileRefKind = "artifact" | "attachment";
export type MessageFileRef = { ref: string; name: string; kind: FileRefKind };

/** 一条消息里可能承载文件的最小结构；真实的 Message 可直接传入。 */
type MessageFileCarrier = {
  role?: string;
  artifacts?: ReadonlyArray<{ id?: string; name?: string }>;
  attachments?: ReadonlyArray<{ id?: string; name?: string }>;
};

/** 提取一条消息里的全部文件锚点，供接入时按真实文件-消息建立关联。 */
export function collectMessageFileRefs(message: MessageFileCarrier | undefined): MessageFileRef[] {
  if (!message) return [];
  const refs: MessageFileRef[] = [];
  for (const artifact of message.artifacts ?? []) {
    if (artifact?.id) refs.push({ ref: artifact.id, name: artifact.name ?? "", kind: "artifact" });
  }
  for (const attachment of message.attachments ?? []) {
    if (attachment?.id) refs.push({ ref: attachment.id, name: attachment.name ?? "", kind: "attachment" });
  }
  return refs;
}

/** AI 回复角色：演示产物用 ai，真实 PPT 产物用 result。 */
function isAiReply(message: MessageFileCarrier | undefined): boolean {
  return message?.role === "ai" || message?.role === "result";
}

/** 只在 AI 回复的产物里找锚点。用户消息/上传附件绝不作为定位目标。 */
function messageHasArtifactRef(message: MessageFileCarrier | undefined, fileRef: string): boolean {
  return Boolean(message && isAiReply(message) && (message.artifacts ?? []).some(item => item?.id === fileRef));
}

/** 锚点是否落在用户上传附件上：用于识别不能安全升级的旧关联。 */
function messageHasAttachmentRef(message: MessageFileCarrier | undefined, fileRef: string): boolean {
  return (message?.attachments ?? []).some(item => item?.id === fileRef);
}

/**
 * 真实模式：AI 产物进入资料库时写来源关联。
 * 只接受消息 artifacts 里确实存在的产物 id；用户附件（attachments）一律拒绝，
 * 避免资料库文件定位到用户上传消息。写入失败按既有错误语义返回，绝不假装成功。
 */
export function recordRealArtifactSource(
  storage: SourceLinkStorage,
  input: {
    fileId: string;
    conversationId: number;
    messageIndex: number;
    message: MessageFileCarrier | undefined;
    artifactId: string;
  },
): WriteLinksResult {
  const artifact = input.message?.artifacts?.find(item => item?.id === input.artifactId);
  if (typeof artifact?.id !== "string" || !artifact.id) return { ok: false, error: "invalid-link" };
  return setSourceLink(false, storage, input.fileId, {
    conversationId: input.conversationId,
    fileRef: artifact.id,
    messageIndex: input.messageIndex,
  });
}

// ── 演示模式种子：示例文件 → 模拟任务 + 对话消息 + 关联 ─────────────────────

export type DemoLibraryFile = {
  id: string;
  name: string;
  /** 资料库里「来源」列的文本；同来源的文件归到同一个模拟任务 */
  source: string;
  size?: string;
  /**
   * 历史大小文案（老落盘数据里的那一版，例如 2.9MB）。
   * 老种子比较用它重建当年的形状：老数据里写的就是这些文案，
   * 认得出「用户没改过」才敢升级。用户改过 size 仍然算改过。
   */
  legacySize?: string;
};

/** 演示任务：消息使用项目真实类型，可直接作为 HistoryItem 注入。 */
export type DemoLibraryConversation = {
  id: number;
  title: string;
  messages: Message[];
  /** 稳定来源标识（= 来源文本）；用于复用同一来源任务的 id */
  key: string;
};

export type DemoLibrarySeed = {
  conversations: DemoLibraryConversation[];
  links: LibrarySourceLinks;
};

export type DemoSeedOptions = {
  /** 上一次持久化的关联；同一来源已有任务时复用它原来的 id，保证原关联不失效。 */
  existingLinks?: LibrarySourceLinks;
  /** 需要避开的 id（例如运行时用户任务）；没有身份信息，一律不占用、不覆盖。 */
  reservedIds?: Iterable<number>;
};

// 确定性 hash（FNV-1a 32 位）：同一来源文本永远得到同一基础 id，与种子顺序无关。
function stableConversationId(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // 落在高位段，降低与日常自增任务 id 重合的概率。
  return 0x10000000 + (hash >>> 0) % 0x0fffffff;
}

/** 供接入与测试使用的稳定派生 id（未经避让）。 */
export function demoTaskStableId(source: string): number {
  return stableConversationId(source);
}

/**
 * 为每个来源分配任务 id：
 * 1) 已有 link 里同一来源的任务，原 id 复用（即使该 id 也出现在 reservedIds 里）；
 * 2) 否则用稳定派生 id，避开已分配、被其它来源占用、以及无身份的用户任务 id；
 * 全程不覆盖任何已有 id。按来源排序后分配，保证与输入顺序无关。
 */
function planConversationIds(sources: string[], options: DemoSeedOptions): Map<string, number> {
  const reserved = new Set<number>(options.reservedIds ?? []);
  const ownedById = new Map<number, string>();
  for (const link of Object.values(options.existingLinks ?? {})) {
    if (typeof link.conversationKey === "string") ownedById.set(link.conversationId, link.conversationKey);
  }

  const assigned = new Set<number>();
  const plan = new Map<string, number>();

  for (const source of sources) {
    // 1) 复用：已有 link 中同一来源的任务 id。
    let reused: number | undefined;
    for (const [id, owner] of ownedById) {
      if (owner === source && !assigned.has(id)) {
        reused = id;
        break;
      }
    }
    if (reused !== undefined) {
      assigned.add(reused);
      plan.set(source, reused);
      continue;
    }

    // 2) 派生稳定 id，避让已分配 / 他人占用 / 无身份的用户任务。
    let id = stableConversationId(source);
    let guard = 0;
    while (
      assigned.has(id)
      || (ownedById.has(id) && ownedById.get(id) !== source)
      || (reserved.has(id) && ownedById.get(id) !== source)
    ) {
      id = id >= 0x7ffffffe ? 0x10000000 : id + 1;
      guard += 1;
      if (guard > 0x0fffffff) throw new Error("no free demo task id");
    }
    assigned.add(id);
    plan.set(source, id);
  }

  return plan;
}

function taskTitleFromSource(source: string): string {
  const segments = source.split("/").map(part => part.trim()).filter(Boolean);
  return segments.length ? segments[segments.length - 1] : source;
}

function extensionOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

export function artifactExtension(name: string): TaskArtifactExtension {
  const extension = extensionOf(name);
  if (extension === "pdf") return "pdf";
  if (extension === "doc" || extension === "docx") return "docx";
  if (extension === "xls" || extension === "xlsx") return "xlsx";
  if (extension === "ppt" || extension === "pptx") return "pptx";
  if (extension === "eml") return "eml";
  if (extension === "msg") return "msg";
  if (extension === "png") return "png";
  if (extension === "jpeg" || extension === "jpg") return "jpeg";
  // 其余未收编格式用 html 占位；extension 只影响图标与副标题，不参与定位。
  return "html";
}

/** 构造真实 TaskArtifact（AI 产物）。资料库里的文件全部来自 AI 回复，不放用户附件。 */
function demoArtifact(file: DemoLibraryFile, fileRef: string): TaskArtifact {
  return {
    id: fileRef,
    name: file.name,
    extension: artifactExtension(file.name),
    size: file.size ?? "",
  };
}

/**
 * 老种子用的产物大小：当年写进 localStorage 的那一版文案（legacySize）。
 * 没有历史文案的文件（后加的样例）退回当前大小。
 */
function legacyArtifact(file: DemoLibraryFile, fileRef: string): TaskArtifact {
  return { ...demoArtifact(file, fileRef), size: file.legacySize ?? file.size ?? "" };
}

/**
 * 模拟需求：每个产物都由用户单独提出一条请求，对话才会「一条消息一条回复」。
 * 第一条说明任务背景与该产物；后续条目自然承接上一轮，继续要下一份资料。
 */
function demoRequestText(source: string, title: string, file: DemoLibraryFile, index: number): string {
  const segments = source.split("/").map(part => part.trim()).filter(Boolean);
  const scope = segments.length > 1 ? segments[0] : "本次工作";
  const name = `《${file.name}》`;
  if (index === 0) return `请协助${scope}完成「${title}」，整理所需资料并生成${name}。`;
  return `请继续「${title}」的整理，再补充一份${name}。`;
}

/** AI 执行过程复用项目现有的 ExecutionProcess 展示，步骤内容与本轮产物/格式相关。 */
function demoProcessPreset(title: string, file: DemoLibraryFile): NonNullable<Message["preset"]> {
  const hasSlides = /\.(ppt|pptx)$/i.test(file.name);
  const hasSheet = /\.(xls|xlsx)$/i.test(file.name);
  const actions: { label: string; icon: ToolKind }[] = [
    { label: `明确「${title}」的目标与范围`, icon: "react-read" },
    { label: `核对《${file.name}》所需资料与数据`, icon: "react-analyze" },
    { label: "拟定交付结构与内容要点", icon: "react-generate" },
    ...(hasSheet ? [{ label: "整理数据与核对统计口径", icon: "react-execute" as ToolKind }] : []),
    ...(hasSlides ? [{ label: "排版并渲染演示页", icon: "react-execute" as ToolKind }] : []),
    { label: "检查内容一致性与格式", icon: "react-check" },
    { label: `输出《${file.name}》`, icon: "react-summarize" },
  ];
  return { running: `正在生成《${file.name}》`, title: `${title}交付`, actions };
}

/** 演示文件锚点：只由文件 id 派生，种子与升级迁移共用。 */
export function demoLibraryFileRef(fileId: string): string {
  return `demo-lib-file-${fileId}`;
}

/** 生成一条携带产物的 AI 回复：与本轮用户需求一一对应。 */
export function demoArtifactMessage(file: DemoLibraryFile, fileRef: string): Message {
  return {
    role: "ai",
    text: `已按需求整理并生成《${file.name}》，可在资料库查看。`,
    instant: true,
    artifacts: [demoArtifact(file, fileRef)],
  };
}

/**
 * 为演示模式的示例文件生成对应模拟任务、消息与准确关联。
 * 每份产物一轮对话：用户提出这一份的需求 → AI 执行过程（项目现有 process 展示，
 * 步骤与本轮产物相关，纯 mock 不调用模型）→ 该轮的 AI 回复并生成产物。
 * 一条用户消息对应一条 AI 回复，绝不出现没有需求就直接蹦出的连续 AI 回复。
 * 资料库文件一律锚定 AI 产物 artifact，绝不指向用户消息或用户附件。
 * 锚点 `demo-lib-file-<id>` 与文件顺序、类型无关，永远稳定。
 *
 * 输入用调用方当时的文件列表，避免复制资料库列表造成数据漂移。
 * 任务 id 由来源文本确定性派生；existingLinks 用于复用原 id，reservedIds 用于避开用户任务。
 */
export function buildDemoLibrarySources(files: DemoLibraryFile[], options: DemoSeedOptions = {}): DemoLibrarySeed {
  const groups = new Map<string, DemoLibraryFile[]>();
  for (const file of files) {
    if (!file || typeof file.id !== "string" || typeof file.name !== "string") continue;
    const groupKey = file.source || file.name;
    const group = groups.get(groupKey) ?? [];
    group.push(file);
    groups.set(groupKey, group);
  }

  // 按来源排序后分配 id，保证结果与文件/分组顺序无关。
  const idPlan = planConversationIds([...groups.keys()].sort(), options);
  const conversations: DemoLibraryConversation[] = [];
  const links: LibrarySourceLinks = {};

  for (const [source, groupFiles] of groups) {
    const conversationId = idPlan.get(source);
    if (conversationId === undefined) continue;
    const title = taskTitleFromSource(source);
    const messages: Message[] = [];

    const bundleFiles = groupFiles.filter(file => isDemoBundleFile(source, file.name));
    for (const [index, file] of groupFiles.filter(file => !isDemoBundleFile(source, file.name)).entries()) {
      const fileRef = demoLibraryFileRef(file.id);
      const preset = demoProcessPreset(title, file);
      messages.push({ role: "user", text: demoRequestText(source, title, file, index), instant: true });
      messages.push({
        role: "process",
        text: "",
        instant: true,
        controlledProcess: true,
        thinking: false,
        preset,
        progress: { shown: preset.actions.length, batchStart: preset.actions.length },
      });
      const messageIndex = messages.length;
      messages.push(demoArtifactMessage(file, fileRef));
      links[file.id] = { conversationId, conversationKey: source, fileRef, messageIndex };
    }

    if (bundleFiles.length) {
      const names = bundleFiles.map(file => `《${file.name}》`).join("、");
      const preset = { running: `正在整理${title}`, title: `${title}交付`, actions: [
        { label: "整理范围与模拟业务资料", icon: "react-read" as ToolKind },
        { label: "生成文档、表格与所需文件", icon: "react-execute" as ToolKind },
        { label: "检查文件格式与内容", icon: "react-check" as ToolKind },
      ] };
      messages.push({ role: "user", text: `请整理${title}，同时提供${names}。`, instant: true });
      messages.push({ role: "process", text: "", instant: true, controlledProcess: true, thinking: false, preset,
        progress: { shown: preset.actions.length, batchStart: preset.actions.length } });
      messages.push({ role: "ai", text: `已整理${title}，共 ${bundleFiles.length} 份文件。以下资料使用合成办公样例，可分别预览或下载。`, instant: true,
        artifacts: bundleFiles.map(file => demoArtifact(file, demoLibraryFileRef(file.id))) });
      for (const file of bundleFiles) links[file.id] = { conversationId, conversationKey: source, fileRef: demoLibraryFileRef(file.id), messageIndex: messages.length - 1 };
    }

    conversations.push({ id: conversationId, title, messages, key: source });
  }

  return { conversations, links };
}

// ── 老数据升级保护：按历史真实种子 + 持久化形态严格识别 ────────────────────
//
// 旧数据是历史版本确实写进 localStorage 的，不是理想化的简化结构：
// ・产物是完整 TaskArtifact（id / name / extension / size），用户上传的是完整 ChatAttachment；
// ・执行过程带整套 preset.actions（含表格 / 幻灯片步骤），不是占位的一行文案。
// ・落盘会剥离附件里的 Blob（file）与预览地址（previewUrl）；展示后还会回写 needsTypewriter。
// 所以先按「历史真实种子 → 持久化形态」重建规范消息，再与用户数据逐字段严格比对：
// 键集合一致、值递归相等；多一个字段、少一个字段、任一值改变都视为已修改。
// 无法确认未被修改就保留原样——不升级、不伪造回复、不复活已删内容。

/**
 * 归一化只处理「历史流程确定会产生」的字段、位置与值，绝不按名字递归剥离：
 * ・`needsTypewriter`：只在消息这一层，且值就是历史流程写回的 `false` 时才归一
 *   （应用展示历史消息时统一补这个值）。`true` 或出现在别处（例如产物上）都不是
 *   历史那一步写的，必须原样保留，由严格比对判为「已修改」。
 * ・`file` / `previewUrl`：只在附件（message.attachments[i]）这一层，落盘一定被剥离。
 *   产物上新增的同名视图字段不在这个位置，保留差异。
 * 其余位置、其余字段一律不归一，避免把用户新增的数据掩盖成「未修改」。
 */
const PERSISTED_MESSAGE_FLAGS: ReadonlyArray<readonly [string, unknown]> = [["needsTypewriter", false]];
const PERSISTED_ATTACHMENT_RUNTIME_KEYS = new Set(["file", "previewUrl"]);

function toPersistedAttachment(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const clean: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (PERSISTED_ATTACHMENT_RUNTIME_KEYS.has(key)) continue;
    clean[key] = item;
  }
  return clean;
}

function toPersistedMessage(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const clean: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    // 历史流程写回的展示标记：位置与值都对得上才归一。
    if (PERSISTED_MESSAGE_FLAGS.some(([flag, expected]) => flag === key && Object.is(item, expected))) continue;
    if (key === "attachments" && Array.isArray(item)) {
      clean[key] = item.map(toPersistedAttachment);
      continue;
    }
    clean[key] = item;
  }
  return clean;
}

/** 把用户数据归一成落盘后的形状，再与历史种子比对。只认消息 / 附件两层，不深度递归剥离。 */
function toPersistedShape(messages: ReadonlyArray<Message>): unknown[] {
  return messages.map(toPersistedMessage);
}

/** 旧版演示种子的产物/附件奇偶判定：与文件顺序无关，只由文件 id 决定。 */
function legacyParity(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash % 2;
}

/** 历史版本把展示用的大小文案换算成附件的字节数。 */
function parseSizeToBytes(size: string | undefined): number {
  if (!size) return 0;
  const match = /^([\d.]+)\s*(B|KB|MB|GB)?$/i.exec(size.trim());
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return 0;
  const unit = (match[2] ?? "B").toUpperCase();
  const factor = unit === "GB" ? 1024 ** 3 : unit === "MB" ? 1024 ** 2 : unit === "KB" ? 1024 : 1;
  return Math.round(value * factor);
}

function isImageExtension(extension: string): boolean {
  return extension === "png" || extension === "jpg" || extension === "jpeg"
    || extension === "gif" || extension === "webp" || extension === "svg";
}

/**
 * 严格结构相等：对象键集合必须完全相同（顺序无关），数组长度一致，值递归相等。
 * 与 assert.deepStrictEqual 语义一致，但不依赖 Node/DOM 运行时。
 */
function strictEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false;
    if (!strictEqual(aObj[key], bObj[key])) return false;
  }
  return true;
}

/**
 * 第 1 代旧种子的真实形态：一份文件一条消息，产物与附件都是完整对象。
 * 文件走附件还是产物由 id 的稳定奇偶决定；附件在落盘后只剩元数据（无 Blob / 预览地址）。
 */
export function legacyDemoSeedMessages(files: DemoLibraryFile[]): Array<Record<string, unknown>> {
  return files.map(file => {
    const ref = demoLibraryFileRef(file.id);
    if (legacyParity(file.id) === 1) {
      const extension = extensionOf(file.name);
      return {
        role: "user",
        text: `上传文件：${file.name}`,
        instant: true,
        attachments: [{
          id: ref,
          name: file.name,
          size: parseSizeToBytes(file.legacySize ?? file.size),
          extension,
          image: isImageExtension(extension),
          status: "ready",
        }],
      };
    }
    return {
      role: "ai",
      text: `已整理文件：${file.name}`,
      instant: true,
      artifacts: [legacyArtifact(file, ref)],
    };
  });
}

/** 第 2 代旧种子的执行过程：一次任务一套动作，含表格 / 幻灯片时多两步。 */
function intermediatePreset(title: string, files: DemoLibraryFile[]): NonNullable<Message["preset"]> {
  const hasSlides = files.some(file => /\.(ppt|pptx)$/i.test(file.name));
  const hasSheet = files.some(file => /\.(xls|xlsx)$/i.test(file.name));
  const actions: { label: string; icon: ToolKind }[] = [
    { label: `明确「${title}」的目标与范围`, icon: "react-read" },
    { label: "核对资料口径与已有数据", icon: "react-analyze" },
    { label: "拟定交付结构与内容要点", icon: "react-generate" },
    ...(hasSheet ? [{ label: "整理数据与核对统计口径", icon: "react-execute" as ToolKind }] : []),
    ...(hasSlides ? [{ label: "排版并渲染演示页", icon: "react-execute" as ToolKind }] : []),
    { label: "检查内容一致性与格式", icon: "react-check" },
    { label: "输出可下载产物", icon: "react-summarize" },
  ];
  return { running: `正在生成「${title}」相关产物`, title: `${title}交付`, actions };
}

/**
 * 第 2 代旧种子：一条需求 + 一条执行过程 + N 条连续 AI 回复。
 * 受控标记历史上有过 controlledProcess 与早期 controlled 两种写法，都是真实落过盘的形态。
 */
export function intermediateDemoSeedMessages(
  source: string,
  files: DemoLibraryFile[],
  processFlag: "controlledProcess" | "controlled" = "controlledProcess",
): Array<Record<string, unknown>> {
  const segments = source.split("/").map(part => part.trim()).filter(Boolean);
  const scope = segments.length > 1 ? segments[0] : "本次工作";
  const title = taskTitleFromSource(source);
  const names = files.map(file => `《${file.name}》`).join("、");
  const preset = intermediatePreset(title, files);
  const process: Record<string, unknown> = {
    role: "process",
    text: "",
    instant: true,
    thinking: false,
    preset,
    progress: { shown: preset.actions.length, batchStart: preset.actions.length },
  };
  process[processFlag] = true;
  const messages: Array<Record<string, unknown>> = [
    { role: "user", text: `请协助${scope}完成「${title}」，整理所需资料并生成${names}。`, instant: true },
    process,
  ];
  files.forEach((file, index) => {
    const prefix = index === 0 ? "已按需求完成资料梳理，先输出"
      : index === files.length - 1 ? "最后补齐" : "接着整理";
    const suffix = index === files.length - 1 ? "以上产物已生成完毕，可在资料库查看。" : "其余内容继续整理中。";
    messages.push({
      role: "ai",
      text: `${prefix}《${file.name}》。${suffix}`,
      instant: true,
      artifacts: [legacyArtifact(file, demoLibraryFileRef(file.id))],
    });
  });
  return messages;
}

/**
 * 老数据升级保护：只有消息序列与第 1 代历史种子逐字段一致（用户没增删改任何字段），
 * 才允许替换为新的连贯对话；已修改的任务一律不动，避免覆盖用户内容或复活已删消息。
 *
 * 历史种子按当年的大小文案重建（legacySize）：老落盘数据里写的就是那一版，
 * 换成真实字节数后仍认得出「用户没改过」；用户真改过 size 依然算改过。
 */
export function isUntouchedLegacyDemoMessages(
  messages: ReadonlyArray<Message>,
  files: DemoLibraryFile[],
): boolean {
  return strictEqual(toPersistedShape(messages), legacyDemoSeedMessages(files));
}

/**
 * 第 2 代旧种子（一条需求 + 一条执行过程 + N 条连续 AI 回复）的严格识别。
 * 执行过程与产物的所有字段都要一致才允许升级成「一条需求一条回复」。
 */
export function isUntouchedIntermediateDemoMessages(
  messages: ReadonlyArray<Message>,
  source: string,
  files: DemoLibraryFile[],
): boolean {
  const actual = toPersistedShape(messages);
  return (["controlledProcess", "controlled"] as const).some(flag =>
    strictEqual(actual, intermediateDemoSeedMessages(source, files, flag)));
}

/** Only a complete, unchanged current-generation sample qualifies for an
 * additional demonstration turn. Never refill missing/deleted/edited cards.
 * Recognize only the exact presentation fields added by the known seed code. */
export function isUntouchedCurrentDemoMessages(
  messages: ReadonlyArray<Message>,
  expected: ReadonlyArray<Message>,
): boolean {
  if (messages.length !== expected.length) return false;
  const normalized = messages.map((message, index) => {
    const sample = expected[index];
    const copy = {...message};
    if (sample && sample.at === undefined && (sample.role === "user" || sample.role === "ai")
      && message.at === demoMessageAt(index)) delete copy.at;
    if (sample?.role === "process" && sample.preset && sample.processDurationMs === undefined
      && message.processDurationMs === (3 + sample.preset.actions.length * 2) * 1000) delete copy.processDurationMs;
    return copy;
  });
  return strictEqual(toPersistedShape(normalized), toPersistedShape(expected));
}

// ── 定位解析：优先按稳定锚点找消息，不依赖下标 ──────────────────────────────

export type LibraryLocateFailure =
  | "no-source"
  | "conversation-deleted"
  | "message-deleted"
  /** 旧关联指向用户消息/上传附件：不允许跳过去，也无法安全地自动升级 */
  | "unsafe-legacy-link";

export type LibraryLocateResult =
  | { kind: "found"; conversationId: number; messageIndex: number; fileRef: string }
  | { kind: "missing"; reason: LibraryLocateFailure };

type LocateConversation = {
  id: number;
  messages: ReadonlyArray<MessageFileCarrier>;
};

export function resolveLibraryFileLocation(input: {
  fileId: string;
  links: LibrarySourceLinks;
  conversations: LocateConversation[];
}): LibraryLocateResult {
  const link = input.links?.[input.fileId];
  if (!link) return { kind: "missing", reason: "no-source" };

  const conversation = (input.conversations ?? []).find(item => item.id === link.conversationId);
  if (!conversation) return { kind: "missing", reason: "conversation-deleted" };

  const messages = conversation.messages ?? [];
  // 主路径：只在 AI 回复的产物里按稳定锚点扫描，前面增删消息也不影响命中正确消息。
  // 用户消息与上传附件一律不作为定位目标，即使旧关联里记的是附件锚点。
  const foundIndex = messages.findIndex(message => messageHasArtifactRef(message, link.fileRef));
  if (foundIndex >= 0) {
    return { kind: "found", conversationId: link.conversationId, messageIndex: foundIndex, fileRef: link.fileRef };
  }

  // 旧关联仍指向用户上传附件（或用户消息里的产物）：说明这份旧数据没有被安全升级。
  // 不跳到用户消息、也不伪造回复；明确提示，让用户自行处理。
  const legacyOnUserMessage = messages.some(message =>
    messageHasAttachmentRef(message, link.fileRef)
    || (message?.role === "user" && (message.artifacts ?? []).some(item => item?.id === link.fileRef)));
  if (legacyOnUserMessage) return { kind: "missing", reason: "unsafe-legacy-link" };

  // 锚点消失 = 目标消息里已没有这个文件，明确报删除，不退回相邻消息。
  return { kind: "missing", reason: "message-deleted" };
}

/** 失败原因对应的用户提示文案，保证各入口口径一致。 */
export function libraryLocateFailureText(reason: LibraryLocateFailure): string {
  if (reason === "no-source") return "该文件没有关联的消息";
  if (reason === "conversation-deleted") return "来源任务已删除，无法定位";
  if (reason === "unsafe-legacy-link") return "来源仍是旧版用户上传记录，未改动内容，暂无法定位到 AI 产物";
  return "来源消息已删除，无法定位";
}
