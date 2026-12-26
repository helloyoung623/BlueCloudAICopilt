// 项目文件的持久化层。
//
// 目标：真实文件刷新后必须还能读。做法分两层：
// ・内容层：文件 Blob 写进 IndexedDB（见 ./file-content-store.ts），不受 localStorage 5MB 配额限制；
// ・描述层：localStorage 只记「这个文件的内容存在哪个键下」，体积恒定。
//
// 三条硬规则：
// 1. 同步落盘（模式切换瞬间）必须与已有存储合并，绝不能把 data / idb 内容降级成纯元信息；
// 2. 内容还没从 IndexedDB 取回来（contentPending）时，同样沿用已存的内容描述，不覆盖；
// 3. 「内容已保存」只在 IndexedDB 事务真的提交（oncomplete）之后才成立：
//    没确认提交的 Blob 只能先写元信息，等提交成功再升级成内容引用；
// 4. 真的存不下时返回失败清单，由上层明确提示用户，绝不假装保存成功。
//
// 不写 localStorage、不感知模式：键与模式分区仍由 mode-data.ts 负责。

import type { CloudFolderSource, ProjectFile, ProjectFiles, ProjectItem, SourceStatus } from "./types.ts";
import { getFileContent, putFileContent } from "./file-content-store.ts";

type StoredFileBase = {
  id: string;
  name: string;
  owner: string;
  createdAt: number;
  status: SourceStatus;
  size: number;
  /** 演示文件夹：标记与子文件也必须落盘，否则刷新后文件夹行会退化成普通文件、丢图标和子文件。 */
  isFolder?: boolean;
  children?: StoredFile[];
  /** 文件夹云盘来源与跳转链接：丢了刷新后跳转提示会退回默认 OneDrive / 旧链接。 */
  cloudSource?: CloudFolderSource;
  webUrl?: string;
};
type StoredFile =
  | (StoredFileBase & { kind: "url"; url: string })
  | (StoredFileBase & { kind: "idb"; mime: string })
  | (StoredFileBase & { kind: "data"; dataUrl: string })
  | (StoredFileBase & { kind: "cloud" })
  | (StoredFileBase & { kind: "meta" });
export type StoredProjectFiles = { sources: StoredFile[]; artifacts: StoredFile[] };
export type StoredProjectItem = Omit<ProjectItem, "files"> & { files?: StoredProjectFiles };

/** IndexedDB 不可用时的兜底内联上限：超过它的文件只能靠 IndexedDB。 */
const INLINE_LIMIT = 512 * 1024;
/** 对外暴露同一口径，让导入流程能判断「写不进文件库时还能不能退回内联」。 */
export const INLINE_CONTENT_LIMIT = INLINE_LIMIT;

const sizeOf = (file: ProjectFile): number => file.blob ? file.blob.size : file.size;
const folderMetaOf = (file: ProjectFile): Pick<StoredFileBase, "isFolder" | "children" | "cloudSource" | "webUrl"> => {
  if (!file.isFolder && !file.children && !file.cloudSource && !file.webUrl) return {};
  return {
    ...(file.isFolder ? { isFolder: true } : {}),
    ...(file.cloudSource ? { cloudSource: file.cloudSource } : {}),
    ...(file.webUrl ? { webUrl: file.webUrl } : {}),
    ...(file.children ? { children: file.children.map(child => toStoredFileSync(child)) } : {}),
  };
};
const baseOf = (file: ProjectFile): StoredFileBase => ({
  id: file.id,
  name: file.name,
  owner: file.owner,
  createdAt: file.createdAt,
  status: file.status,
  size: sizeOf(file),
  ...folderMetaOf(file),
});
const mimeOf = (file: ProjectFile): string =>
  (file.blob && file.blob.type) || "application/octet-stream";

/** 取出已有条目里的内容描述（不含元信息），用于合并时保留内容。 */
function contentOf(file: StoredFile): Partial<StoredFile> {
  if (file.kind === "url") return { kind: "url", url: file.url };
  if (file.kind === "idb") return { kind: "idb", mime: file.mime };
  if (file.kind === "data") return { kind: "data", dataUrl: file.dataUrl };
  return { kind: "meta" };
}

const hasContent = (file: StoredFile | undefined): file is StoredFile =>
  Boolean(file && file.kind !== "meta");

/** 上次存过的同一文件（按 id 匹配），用来在合并时保住内容。 */
function previousIndex(previous: readonly StoredProjectItem[]): Map<string, StoredFile> {
  const index = new Map<string, StoredFile>();
  for (const project of previous) {
    const files = project.files;
    if (!files) continue;
    for (const file of [...(files.sources ?? []), ...(files.artifacts ?? [])]) {
      if (file && file.id) index.set(file.id, file);
    }
  }
  return index;
}

function toStoredFileSync(file: ProjectFile, previous?: StoredFile): StoredFile {
  const base = baseOf(file);
  if (file.blob) {
    // 本次提交已经把内容读成内联 data URL（IndexedDB 写失败的小文件）：
    // 同步落盘就能写入真实内容，不必等异步那一步 —— 否则「写完立即刷新」会读到空壳。
    if (file.inlineDataUrl) return { ...base, kind: "data", dataUrl: file.inlineDataUrl };
    // 内容已经存过（内联或 IndexedDB），同步落盘只更新元信息，不能把内容抹掉。
    if (previous?.kind === "data") return { ...base, kind: "data", dataUrl: previous.dataUrl };
    if (previous?.kind === "idb") return { ...base, kind: "idb", mime: previous.mime };
    // 只有确认提交过（commitFileContents / 异步落盘等到了 oncomplete）才能声称内容在文件库里。
    // 刚拿到 Blob、事务还没提交时必须老实写元信息：否则刷新后就是「说有内容、其实读不到」。
    if (file.contentSaved) return { ...base, kind: "idb", mime: mimeOf(file) };
    return { ...base, kind: "meta" };
  }
  if (file.url) return { ...base, kind: "url", url: file.url };
  // 内存里暂时没有内容：要么还在从 IndexedDB 取回，要么本来就没有 —— 一律沿用已有描述。
  if (hasContent(previous)) return { ...base, ...contentOf(previous) } as StoredFile;
  return { ...base, kind: "meta" };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("当前环境不支持读取文件内容"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件内容失败"));
    reader.readAsDataURL(blob);
  });
}

function normalizeFiles(files: ProjectFiles | StoredProjectFiles): StoredProjectFiles {
  return {
    sources: (files.sources ?? []).filter(Boolean) as StoredFile[],
    artifacts: (files.artifacts ?? []).filter(Boolean) as StoredFile[],
  };
}

/**
 * 同步版本：模式切换瞬间用。只更新元信息，内容描述一律沿用已有记录，
 * 因此「小文件已保存 → 切模式」不会再把内容覆盖成纯元信息。
 */
export function toStoredProjects(
  projects: readonly ProjectItem[],
  previous: readonly StoredProjectItem[] = [],
): StoredProjectItem[] {
  const index = previousIndex(previous);
  return projects.map(project => {
    if (!project.files) {
      const { files: _files, ...rest } = project;
      return rest;
    }
    return { ...project, files: normalizeFiles({
      sources: project.files.sources.map(file => toStoredFileSync(file, index.get(file.id))),
      artifacts: project.files.artifacts.map(file => toStoredFileSync(file, index.get(file.id))),
    }) };
  });
}

export type StoredProjectsResult = {
  projects: StoredProjectItem[];
  /** 内容没能存下的文件（名字），上层必须明确提示，不能提示导入/保存成功。 */
  failures: string[];
};

/**
 * 异步版本：常规落盘。把每个 Blob 写进 IndexedDB（无大小上限），
 * 写失败时小文件退回内联 data URL，仍失败才记进 failures。
 */
export async function toStoredProjectsWithContent(
  projects: readonly ProjectItem[],
  previous: readonly StoredProjectItem[] = [],
): Promise<StoredProjectsResult> {
  const index = previousIndex(previous);
  const failures: string[] = [];

  const convert = async (file: ProjectFile): Promise<StoredFile> => {
    const prev = index.get(file.id);
    if (!file.blob) return toStoredFileSync(file, prev);
    const base = baseOf(file);
    // 提交阶段已把内容读成内联 data URL：直接用它，不再重复写 IndexedDB 或重复读 Blob。
    if (file.inlineDataUrl) return { ...base, kind: "data", dataUrl: file.inlineDataUrl };
    // 已经确认提交过（导入/上传流程 await 过事务）：直接记内容引用，避免重复写同一批字节。
    if (file.contentSaved) return { ...base, kind: "idb", mime: mimeOf(file) };
    if (await putFileContent(file.id, file.blob)) {
      return { ...base, kind: "idb", mime: mimeOf(file) };
    }
    // IndexedDB 写不进或事务没提交（隐私模式 / 存储被禁用）：小文件退回内联，大文件如实报失败。
    if (file.blob.size <= INLINE_LIMIT) {
      try {
        return { ...base, kind: "data", dataUrl: await blobToDataUrl(file.blob) };
      } catch {
        // 继续走失败分支
      }
    }
    failures.push(file.name);
    // 之前存过内容就继续沿用，至少不会因为这次写失败把旧内容也弄丢。
    return hasContent(prev) ? { ...base, ...contentOf(prev) } as StoredFile : { ...base, kind: "meta" };
  };

  const stored = await Promise.all(projects.map(async project => {
    if (!project.files) {
      const { files: _files, ...rest } = project;
      return rest;
    }
    return {
      ...project,
      files: normalizeFiles({
        sources: await Promise.all(project.files.sources.map(convert)),
        artifacts: await Promise.all(project.files.artifacts.map(convert)),
      }),
    };
  }));

  return { projects: stored, failures };
}

export type CommitResult = {
  /** 内容已经持久化（或 URL 文件本来就不需要写内容）的文件。 */
  saved: ProjectFile[];
  /** 内容没能持久化的文件（名字），上层必须明确提示，不能提示导入成功。 */
  failures: string[];
};

/**
 * 导入 / 上传的「提交闸门」：等 IndexedDB 事务真的提交（oncomplete）后，才把文件交给界面。
 * 顺序很关键 —— 先提交、再加进项目状态，界面就不会出现「已保存但刷新后读不到」的中间态。
 */
export async function commitFileContents(files: readonly ProjectFile[]): Promise<CommitResult> {
  const results = await Promise.all(files.map(async file => {
    if (!file.blob) return { file: { ...file, contentSaved: true } as ProjectFile, failed: false };
    // 第一选择：写进文件库，等事务真正提交。
    if (await putFileContent(file.id, file.blob)) {
      return { file: { ...file, contentSaved: true } as ProjectFile, failed: false };
    }
    // 写不进文件库的小文件：必须在这里就把内容真正读成内联 data URL 才算成功。
    // 关键 —— 不能把「稍后异步落盘会兜底」当成功：那样在异步完成前刷新就是「列表有、内容丢」。
    // 只有内联也真正读成功，才把 inlineDataUrl 挂到文件上交给上层同步落盘。
    if (file.blob.size <= INLINE_LIMIT) {
      try {
        const inlineDataUrl = await blobToDataUrl(file.blob);
        return { file: { ...file, inlineDataUrl } as ProjectFile, failed: false };
      } catch {
        // 内联也读不出来：如实判失败，绝不当成功。
        return { file, failed: true };
      }
    }
    // 大文件又写不进文件库，又没有内联兜底：如实报失败。
    return { file, failed: true };
  }));
  return {
    saved: results.filter(item => !item.failed).map(item => item.file),
    failures: results.filter(item => item.failed).map(item => item.file.name),
  };
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("无效的文件内容");
  const mime = /^data:([^;,]+)/.exec(dataUrl.slice(0, comma))?.[1] ?? "application/octet-stream";
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function fromStoredFile(file: StoredFile): ProjectFile {
  const base = {
    id: file.id,
    name: file.name,
    owner: file.owner,
    createdAt: file.createdAt,
    status: file.status,
    // 文件夹标记与子文件只在演示 mock 里出现；丢了它刷新后就会显示成通用文件图标。
    ...(file.isFolder ? { isFolder: true } : {}),
    ...(file.cloudSource ? { cloudSource: file.cloudSource } : {}),
    ...(file.webUrl ? { webUrl: file.webUrl } : {}),
    ...(file.children ? { children: file.children.map(fromStoredFile) } : {}),
  };
  if (file.kind === "url") return { ...base, url: file.url, size: file.size };
  if (file.kind === "data") {
    try {
      return { ...base, blob: dataUrlToBlob(file.dataUrl), size: file.size };
    } catch {
      // 内容损坏时仍保留条目，但明确标记没有内容。
    }
  }
  // 内容在 IndexedDB 里：先标 pending，异步回填，不冒充已就绪、也不算丢失。
  if (file.kind === "cloud") return { ...base, url: "", size: file.size, cloudContent: true };
  if (file.kind === "idb") return { ...base, url: "", size: file.size, contentPending: true };
  return { ...base, url: "", size: file.size, contentMissing: true };
}

function isStoredFiles(files: unknown): files is StoredProjectFiles {
  if (!files || typeof files !== "object") return false;
  const value = files as Record<string, unknown>;
  if (!Array.isArray(value.sources) || !Array.isArray(value.artifacts)) return false;
  return [...value.sources, ...value.artifacts].every(item =>
    Boolean(item) && typeof item === "object" && typeof (item as StoredFile).kind === "string");
}

/** 读出来时把持久化的描述还原成组件使用的 ProjectFile；老数据原样放行。 */
export function fromStoredProjects(projects: readonly (StoredProjectItem | ProjectItem)[]): ProjectItem[] {
  return projects.map(project => {
    if (!project.files || !isStoredFiles(project.files)) return project as ProjectItem;
    const files = project.files;
    return {
      ...project,
      files: {
        sources: files.sources.map(fromStoredFile),
        artifacts: files.artifacts.map(fromStoredFile),
      },
    };
  });
}

/**
 * 把内容还在 IndexedDB 里的文件取回来。
 * 只返回「id → Blob」，绝不带回读取那一刻的元信息快照：
 * 回填是异步的，期间用户可能改名 / 停用 / 删除 / 重新上传，元信息必须以当前状态为准。
 */
export async function loadPendingFileContents(
  projects: readonly ProjectItem[],
): Promise<{ loaded: Map<string, Blob>; missing: string[] }> {
  const pending: ProjectFile[] = [];
  for (const project of projects) {
    if (!project.files) continue;
    for (const file of [...project.files.sources, ...project.files.artifacts]) {
      if (file?.contentPending && !file.blob) pending.push(file);
    }
  }
  const loaded = new Map<string, Blob>();
  const missing: string[] = [];
  await Promise.all(pending.map(async file => {
    const blob = await getFileContent(file.id);
    if (blob) {
      loaded.set(file.id, blob);
      return;
    }
    missing.push(file.id);
  }));
  return { loaded, missing };
}

/**
 * 把取回的内容合并进当前项目状态：按文件 id 只补内容（blob / size / 标记），
 * 名称、状态、上传人、创建时间等一律保留当前值，绝不覆盖用户在此期间做的修改。
 * 已经被删掉的文件不会因为取回而复活；期间重新上传过内容的文件也不被旧内容顶掉。
 */
export function applyFileContents(
  projects: readonly ProjectItem[],
  loaded: Map<string, Blob>,
): ProjectItem[] {
  if (!loaded.size) return projects as ProjectItem[];
  const merge = (file: ProjectFile): ProjectFile => {
    const blob = loaded.get(file.id);
    if (!blob) return file;
    if (file.blob) return { ...file, contentPending: undefined, contentMissing: undefined };
    // 换成 Blob 形态：url 必须一起丢掉，否则会成为 url + blob 并存的不合法结构。
    const { url: _url, ...rest } = file as ProjectFile & { url?: string };
    return {
      ...rest,
      blob,
      size: blob.size,
      contentSaved: true,
      contentPending: undefined,
      contentMissing: undefined,
    };
  };
  return projects.map(project => project.files
    ? { ...project, files: { sources: project.files.sources.map(merge), artifacts: project.files.artifacts.map(merge) } }
    : project);
}

// Google 快照绝不复制本地 IndexedDB / data URL / 内存 Blob。仅保存已确认的云端内容引用、真实远端 URL 或明确缺失元信息。
export function toCloudStoredProjects(projects: readonly ProjectItem[]): StoredProjectItem[] {
  const convert = (file: ProjectFile): StoredFile => {
    const base: StoredFileBase = {
      id:file.id,name:file.name,owner:file.owner,createdAt:file.createdAt,status:file.status,size:sizeOf(file),
      ...(file.isFolder ? {isFolder:true} : {}),
      ...(file.children ? {children:file.children.map(convert)} : {}),
      ...(file.cloudSource ? {cloudSource:file.cloudSource} : {}),
      ...(file.webUrl && /^https?:\/\//i.test(file.webUrl) ? {webUrl:file.webUrl} : {}),
    };
    if (file.cloudContent) return {...base,kind:"cloud"};
    if (file.url && /^https?:\/\//i.test(file.url)) return {...base,kind:"url",url:file.url};
    return {...base,kind:"meta"};
  };
  return projects.map(project => {
    const { files, ...rest } = project;
    return files ? {...rest,files:{sources:files.sources.map(convert),artifacts:files.artifacts.map(convert)}} : rest;
  });
}
