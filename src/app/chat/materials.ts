import { materialFileByteLimit, materialTurnLimits, PROJECT_STORAGE_MAX_BYTES } from "./material-capacity.mjs";
import type { ChatAttachment } from "../components/attachment-tray";
import type { ProjectFile, ProjectItem } from "../projects/types";
import { extractBrowserXlsx, hasXlsxSignature, type XlsxMaterial } from "./xlsx-material-browser.ts";
import { extractBrowserDocx, hasDocxSignature, type DocxMaterial } from "./docx-material-browser.ts";
import { extractBrowserPdf, hasPdfSignature, type PdfMaterial } from "./pdf-material-browser.ts";

type Identity = { demo: boolean; owner: string | null };
export type ProjectScope = Identity & { projectId: number; origin: string };
type Selection = Identity & { projectId?: number; draftId?: number | null; epoch: number };
export function selectionCurrent(clicked: Selection, current: Selection) {
  return clicked.epoch === current.epoch && clicked.draftId === current.draftId
    && clicked.projectId === current.projectId && clicked.owner === current.owner && clicked.demo === current.demo;
}
type Group = "sources" | "artifacts";
type Failure = "missing" | "unsupported" | "limit" | "invalid" | "unavailable" | "pdf_encrypted" | "pdf_no_text" | "pdf_timeout" | "docx_no_text" | "docx_timeout" | "docx_unsupported" | "docx_invalid" | "xlsx_no_text" | "xlsx_timeout" | "xlsx_unsupported" | "xlsx_invalid";
type Reading = { text: string } | { pdf: PdfMaterial } | { docx: DocxMaterial } | { xlsx: XlsxMaterial } | { error: Failure };
type Entry = { name: string; source: "attachment" | "project" } & Reading;
export type ChatMaterials = Identity & { entries: Entry[] };
export type ProjectRead = { projectId: number; group: Group; signal: AbortSignal; owner: string; token: string };

// 本地上传的身份只随内存中的 File 保留。项目附件另存来源元数据，刷新后重新核验，不保存正文。
const scopes = new WeakMap<Blob, Identity>();
export function bindAttachment(file: File, demo: boolean, owner: string | null) {
  scopes.set(file, { demo, owner });
  return file;
}

export function ownsAttachment(file: File, demo: boolean, owner: string | null) {
  const bound = scopes.get(file);
  return bound?.demo === demo && bound.owner === owner;
}

type Context = Identity & {
  question: string;
  attachments: ChatAttachment[];
  projectId?: number;
  project?: ProjectItem;
  current: () => boolean;
  signal: AbortSignal;
  token?: string;
  download: (id: string, scope: ProjectRead) => Promise<Blob | null>;
};

type Candidate = {
  name: string;
  file?: Blob;
  projectFile?: ProjectFile;
  group?: Group;
  error?: Failure;
};

const MAX_FILES = materialTurnLimits.documents;
const MAX_CHARS = materialTurnLimits.chars;
const MAX_TOTAL = materialTurnLimits.totalChars;

const supportedSource = /\.(txt|md|csv)$/i;

function enabledSources(files: ProjectItem["files"]) {
  return files?.sources.filter(f => f.status === "enabled" && !f.isFolder) ?? [];
}

// 首页只检查来源元数据。整组引用会发送所有启用来源，任一不可用就退回模板。
// UTF-8 字节数作为字符数上界，宁可少推荐。实际内容和权限仍由发送链路重新校验。
export function canSuggestProjectSources(project: ProjectItem, demo: boolean, cloudReady: boolean) {
  if (project.archived || (!demo && !cloudReady)) return false;
  const sources = enabledSources(project.files);
  if (!sources.length || sources.length > MAX_FILES) return false;
  const ids = new Set<string>();
  let remaining = MAX_TOTAL;
  for (const file of sources) {
    if (!file.id || ids.has(file.id) || !supportedSource.test(file.name)
      || file.contentMissing || file.contentPending) return false;
    if (demo ? file.cloudContent : !file.cloudContent) return false;
    ids.add(file.id);
    const size = demo ? file.blob?.size : file.size ?? file.blob?.size;
    if (!size || !Number.isSafeInteger(size) || size < 0 || size > Math.min(MAX_CHARS, remaining, materialFileByteLimit(file.name))
      || (file.blob && file.size !== undefined && file.blob.size !== file.size)) return false;
    remaining -= size;
  }
  return true;
}

function candidates(ctx: Context): Candidate[] {
  const { question, attachments, project, projectId } = ctx;
  const files = project && projectId === project.id && !project.archived ? project.files : undefined;
  const sources = enabledSources(files);
  const selected: Candidate[] = [];
  const seen = new Set<string>();
  function addProject(file: ProjectFile, group: Group) {
    if (seen.has(file.id)) return;
    seen.add(file.id);
    selected.push({ name: file.name, projectFile: file, group });
  }
  const excluded = /(?:不要|不必|禁止|无需|忽略|排除|别|不)(?:再|去)?(?:读取|读|使用|分析|参考|看|用)?(?:本轮|这些|我的)?附件/.test(question);
  for (const item of excluded ? [] : attachments) {
    const { name, file, origin } = item;
    if (origin?.startsWith("项目资料:") || origin?.startsWith("产物:")) {
      // 重新核验当前会话的真实文件 ID，不使用上一次选择时的旧 Blob 或同名文件。
      const group = origin.startsWith("项目资料:") ? "sources" : "artifacts";
      const id = origin.slice(origin.indexOf(":") + 1);
      const scope = item.projectScope;
      const bound = file && scopes.get(file);
      if (item.status !== "ready" || !scope || scope.origin !== origin || scope.projectId !== projectId
        || scope.owner !== ctx.owner || scope.demo !== ctx.demo
        || (bound && (bound.owner !== ctx.owner || bound.demo !== ctx.demo))) {
        selected.push({ name, group, error: "missing" });
        continue;
      }
      const matches = files?.[group].filter(f => f.id === id && f.name === name && f.status === "enabled" && !f.isFolder);
      if (matches?.length === 1) addProject(matches[0], group);
      else selected.push({ name, group, error: "missing" });
      continue;
    }
    const bound = file && scopes.get(file);
    if (item.status !== "ready" || item.id.startsWith("virtual-") || item.id.startsWith("library-")
      || origin || !bound || bound.demo !== ctx.demo || bound.owner !== ctx.owner || file.name !== name || file.size !== item.size) {
      selected.push({ name, error: "missing" });
    } else selected.push({ name, file });
  }
  // 不默认上传项目全部内容。点名时仅使用同一项目的指定来源，不遍历文件夹或自动读取产物。
  const asks = /读取|阅读|总结|分析|根据|基于|查看|提取|整理|概括|查找|引用|对比|参考|概述|解读|汇总|使用|梳理|找出|列出|审阅|请读|帮我读/;
  const reference = /项目(?:中的|里的|内的|的)?(?:资料|文件|文档|来源)/;
  const negative = /不要|不得|不许|禁止|无需|不必|别读|别用|别看|不准|忽略|排除|不使用|不能|不读|不参考|仅限附件|只看附件|如何|怎么/;
  const clauses: string[] = [];
  const references = new Set<string>();
  if (!excluded && !negative.test(question)) {
    const lead = new RegExp("^(?:请帮我|请|帮我|麻烦)?(?:" + asks.source + "|读)(?:一下)?");
    const prefix = /^(?:项目(?:中的|里的|内的|的)?(?:资料|文件|文档|来源)|附件)(?:中的|里的|的)?/;
    const pattern = /[「“《"`']([^」”》"`'\n]+\.[a-z0-9]{1,10})[」”》"`']|([\p{L}\p{N}_.()-]+?\.(?:txt|csv|md|pdf|docx?|xlsx?|pptx?|html?|eml|msg|png|jpe?g|gif|json|zip))(?![a-z0-9_.-])/giu;
    // 只有紧邻已授权文件的纯清单可以省略动词。问位置、格式或换句时结束清单。
    const metadata = /在哪|在什么地方|位置|路径|目录|格式|扩展名|后缀|大小|类型|是否存在|存不存在|存在吗|存在么|有没有|是否有|有无|在不在|还在吗|有吗|有么/;
    for (const sentence of question.split(/[。；！？;!?\n]/)) {
      let continuing = false;
      for (const part of sentence.split(/[，,、]/)) {
        const clause = part.trim();
        const names: string[] = [];
        let previousEnd = -1;
        let action = "";
        for (const match of clause.matchAll(pattern)) {
          const raw = match.index === previousEnd ? match[0].replace(/^(?:以及|还有|和|与|及)/, "") : match[0];
          const name = match[1] ?? raw.replace(lead, "").replace(prefix, "");
          names.push(name);
          // 文件名本身包含“总结”等词时不视作读取指令。
          action += clause.slice(Math.max(previousEnd, 0), match.index) + (match[1] ? "" : raw.slice(0, -name.length));
          previousEnd = match.index + match[0].length;
        }
        action += clause.slice(Math.max(previousEnd, 0));
        const listOnly: boolean = continuing && names.length > 0 && /^(?:以及|还有|和|与|及)?$/.test(action.trim());
        const read = asks.test(action) || /(?:也|一起|顺便|一并)读(?:一下)?$/.test(action);
        const metadataOnly = metadata.test(action) || metadata.test(clause);
        continuing = !metadataOnly && (read || listOnly) && names.length > 0;
        if (continuing) for (const name of names) references.add(name);
        if (read && !metadataOnly) clauses.push(clause);
      }
    }
  }
  const explicit = clauses.some(part => reference.test(part));
  if (references.size) {
    for (const name of references) {
      // 已选条目即使校验失败，也不能按名称去另一个项目重新关联。
      if (selected.some(item => item.name === name)) continue;
      const matches = (explicit || !attachments.length) ? files?.sources.filter(f => f.name === name) ?? [] : [];
      if (matches.length === 1 && sources.includes(matches[0])) addProject(matches[0], "sources");
      else selected.push({ name, group: "sources", error: "missing" });
    }
  } else if (explicit && !selected.some(item => item.group === "sources")) {
    const wholeProject = clauses.some(part => /(?:读取|阅读|总结|分析|概括|汇总|梳理|审阅|解读|请读|帮我读)(?:一下)?(?:当前|本)?(?:全部|所有)?项目(?:中的|里的|内的|的)?(?:全部|所有)?(?:资料|文件|文档|来源)(?:的内容)?[吧呀 ]*$/.test(part));
    if (wholeProject && sources.length && !/\.[a-z0-9]{2,6}\b/i.test(question)) sources.forEach(file => addProject(file, "sources"));
    else selected.push({ name: "项目资料", group: "sources", error: "missing" });
  }
  if (!selected.length && clauses.some(part => part.includes("附件"))) {
    selected.push({ name: "附件", error: "missing" });
  }
  return selected;
}

async function read(candidate: Candidate, ctx: Context, remaining: number, byteBudget: { remaining: number }): Promise<Reading> {
  const { name, projectFile: file, group, error } = candidate;
  if (error) return { error };
  const pdf = /\.pdf$/i.test(name);
  const docx = /\.docx$/i.test(name);
  const xlsx = /\.xlsx$/i.test(name);
  if (!supportedSource.test(name) && !pdf && !docx && !xlsx) return { error: "unsupported" };
  const byteLimit = Math.min(materialFileByteLimit(name), file?.cloudContent ? PROJECT_STORAGE_MAX_BYTES : Infinity, byteBudget.remaining);
  if (!remaining || (candidate.file?.size ?? file?.size ?? file?.blob?.size ?? 0) > byteLimit) return { error: "limit" };
  if (file?.contentMissing || file?.contentPending) return { error: "unavailable" };
  let blob = candidate.file;
  if (file && group && ctx.projectId !== undefined) {
    if (ctx.owner && !ctx.demo) {
      if (!file.cloudContent || !ctx.token) return { error: "unavailable" };
      blob = await ctx.download(file.id, { owner: ctx.owner, token: ctx.token, projectId: ctx.projectId, group, signal: ctx.signal }) ?? undefined;
    } else if (!file.cloudContent) blob = file.blob;
  }
  if (!blob?.size) return { error: "missing" };
  if (blob.size > byteLimit) return { error: "limit" };
  byteBudget.remaining -= blob.size;
  const bytes = await blob.arrayBuffer();
  if (bytes.byteLength !== blob.size) return { error: "invalid" };
  if (pdf) {
    const data = new Uint8Array(bytes);
    // A fake/renamed non-PDF remains unsupported as before; do not load a parser.
    if (!hasPdfSignature(data)) return { error: "unsupported" };
    if (ctx.signal.aborted || !ctx.current()) return { error: "unavailable" };
    const parsed = await extractBrowserPdf(data, { signal: ctx.signal, current: ctx.current, remainingChars: Math.min(MAX_CHARS, remaining) });
    if ("material" in parsed) return { pdf: parsed.material };
    if (parsed.reason === "encrypted") return { error: "pdf_encrypted" };
    if (parsed.reason === "deadline" || (parsed.status === "cancelled" && ctx.signal.reason?.name === "TimeoutError")) return { error: "pdf_timeout" };
    if (parsed.status === "not_readable") return { error: "pdf_no_text" };
    return { error: parsed.status === "cancelled" ? "unavailable" : parsed.status };
  }

  if (docx) {
    const data = new Uint8Array(bytes);
    if (!hasDocxSignature(data)) return { error: "unsupported" };
    if (ctx.signal.aborted || !ctx.current()) return { error: "unavailable" };
    const parsed = await extractBrowserDocx(data, { signal: ctx.signal, current: ctx.current, remainingChars: Math.min(MAX_CHARS, remaining) });
    if ("material" in parsed) return { docx: parsed.material };
    if (parsed.reason === "deadline" || (parsed.status === "cancelled" && ctx.signal.reason?.name === "TimeoutError")) return { error:"docx_timeout" };
    if (parsed.status === "not_readable") return { error:"docx_no_text" };
    if (parsed.status === "unsupported") return { error:"docx_unsupported" };
    if (parsed.status === "invalid") return { error:"docx_invalid" };
    return { error: parsed.status === "cancelled" ? "unavailable" : parsed.status };
  }

  if (xlsx) {
    const data = new Uint8Array(bytes);
    if (!hasXlsxSignature(data)) return { error: "unsupported" };
    if (ctx.signal.aborted || !ctx.current()) return { error: "unavailable" };
    const parsed = await extractBrowserXlsx(data, { signal: ctx.signal, current: ctx.current, remainingChars: Math.min(MAX_CHARS, remaining) });
    if ("material" in parsed) return { xlsx: parsed.material };
    if (parsed.reason === "deadline" || (parsed.status === "cancelled" && ctx.signal.reason?.name === "TimeoutError")) return { error:"xlsx_timeout" };
    if (parsed.status === "not_readable") return { error:"xlsx_no_text" };
    if (parsed.status === "unsupported") return { error:"xlsx_unsupported" };
    if (parsed.status === "invalid") return { error:"xlsx_invalid" };
    return { error: parsed.status === "cancelled" ? "unavailable" : parsed.status };
  }

  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  if (!text || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { error: "invalid" };
  if (text.length > Math.min(MAX_CHARS, remaining)) return { error: "limit" };
  return { text };
}

export async function collectMaterials(ctx: Context): Promise<ChatMaterials | undefined> {
  const check = () => {
    ctx.signal.throwIfAborted();
    if (!ctx.current()) throw new DOMException("Aborted", "AbortError");
  };
  const list = candidates(ctx);
  if (!list.length) return undefined;
  check();
  if (list.length > MAX_FILES) return { demo: ctx.demo, owner: ctx.demo ? null : ctx.owner,
    entries: [{ name: "资料", source: "attachment", error: "limit" }] };
  const deadline = AbortSignal.timeout(materialTurnLimits.deadlineMs);
  const scoped = { ...ctx, signal: AbortSignal.any([ctx.signal, deadline]) };
  let remaining = MAX_TOTAL;
  const byteBudget = { remaining: materialTurnLimits.bytes };
  const entries: Entry[] = [];
  for (const item of list) {
    check();
    const result = deadline.aborted ? { error: "unavailable" as const }
      : await read(item, scoped, remaining, byteBudget).catch(() => ({ error: "invalid" as const }));
    check();
    if ("text" in result) remaining -= result.text.length;
    if ("pdf" in result) remaining -= result.pdf.pages.reduce((sum, page) => sum + (page.status === "text" ? page.text.length : 0), 0);
    if ("docx" in result) remaining -= result.docx.blocks.reduce((sum, block) => sum + block.text.length, 0);
    if ("xlsx" in result) remaining -= result.xlsx.sheets.reduce((sum, sheet) => sum + sheet.cells.reduce((n, cell) => n + ("value" in cell ? cell.value.length : 0), 0), 0);
    entries.push({ name: item.name.slice(0, 160), source: item.group ? "project" : "attachment", ...result });
  }
  return { demo: ctx.demo, owner: ctx.demo ? null : ctx.owner, entries };
}
