import type { CloudFolderSource, PickedFile, ProjectFile, ProjectFiles, SourceStatus } from "./types.ts";
import type { ImportTask } from "../components/import-task-panel.tsx";
import type { CloudSourceTab } from "../components/select-file-dialog.tsx";

export const DEMO_FILE_URL = "/assets/attachment-example.jpeg";

// 来源文件夹跳转目标：provider 决定 tips 文案（OneDrive / SharePoint 是变量，随文件夹来源变化）；
// 链接优先 webUrl，老数据没有 webUrl 时回退到 url；没有链接的文件夹不出现跳转按钮。
export function folderJumpTarget(file: Pick<ProjectFile, "isFolder" | "url" | "webUrl" | "cloudSource">): { provider: CloudFolderSource; href: string } | null {
  if (!file.isFolder) return null;
  const href = file.webUrl || file.url;
  if (!href) return null;
  return { provider: file.cloudSource === "SharePoint" ? "SharePoint" : "OneDrive", href };
}

const SIZE_UNITS = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 } as const;

// 「2.9MB / 860KB」这类展示用文案 → 字节数；无法识别时用 2MB 兜底。
export function parseFileSize(size: string) {
  const match = /^([\d.]+)\s*(B|KB|MB|GB)$/i.exec(size.trim());
  if (!match) return 2 * 1024 * 1024;
  const unit = match[2].toUpperCase() as keyof typeof SIZE_UNITS;
  return Math.max(1, Math.round(Number.parseFloat(match[1]) * (SIZE_UNITS[unit] ?? SIZE_UNITS.MB)));
}

// 云来源（OneDrive / Outlook / SharePoint / 产物）选择文件后加入「来源」。
// 有真实内容就带上真实内容（blob / url），绝不只复制名称和大小。
// demo=false（真实模式）且确实拿不到内容时保留空 url + 字节数并标记 contentMissing：
// 下载会明确失败，不拿示例附件冒充真实文件，也不谎报导入成功。
export function createCloudSourceFiles(
  files: PickedFile[],
  options: { demo?: boolean } = {},
): ProjectFile[] {
  const demo = options.demo !== false;
  return files.map(file => {
    const base = {
      id: crypto.randomUUID(),
      name: file.name,
      owner: "我",
      createdAt: Date.now(),
      status: "enabled" as SourceStatus,
    };
    if (file.blob) return { ...base, blob: file.blob };
    if (file.url) return { ...base, url: file.url, size: file.size };
    if (demo) return { ...base, url: DEMO_FILE_URL, size: file.size };
    return { ...base, url: "", size: file.size, contentMissing: true };
  });
}

// 导入完成的文件写入目标项目「来源」；其它项目保持原对象不变。
export function addSourcesToProject<T extends ProjectItemLike>(
  projects: readonly T[],
  files: PickedFile[],
  projectId: number,
  fallbackFiles: ProjectFiles,
  options: { demo?: boolean } = {},
): T[] {
  return projects.map(project => {
    if (project.id !== projectId) return project;
    const base = project.files ?? fallbackFiles;
    return { ...project, files: { ...base, sources: [...base.sources, ...createCloudSourceFiles(files, options)] } };
  });
}

type ProjectItemLike = { id: number; files?: ProjectFiles };

// 导入批次：保留原演示口径——第 2 个解析失败、第 4 个上传失败，其余上传中。
// now/random 可注入，方便测试断言，不改动线上行为。
export function buildImportTasks(
  files: PickedFile[],
  source: CloudSourceTab | "local",
  projectId: number,
  options: { now?: () => number; random?: () => number } = {},
): ImportTask[] {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const badge = source === "OneDrive" ? "/assets/badge-onedrive.svg"
    : source === "SharePoint" ? "/assets/badge-sharepoint.svg"
      : undefined;

  return files.map((file, index) => {
    const failed = source === "local" ? null : index === 1
      ? { status: "failed" as const, failKind: "parse" as const }
      : index === 3 ? { status: "failed" as const, failKind: "upload" as const } : null;
    return {
      id: `import-${now()}-${index}-${random().toString(36).slice(2, 7)}`,
      name: file.name,
      size: file.size,
      projectId,
      ...(badge ? { badge } : {}),
      ...(source === "local" ? { localUpload: true } : {}),
      ...(failed ?? { status: "uploading" as const }),
    };
  });
}
