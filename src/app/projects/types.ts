import type { FileStatus } from "../components/file-filter";
import type { ProjectMember } from "../components/project-settings-dialogs";

// 状态口径与筛选「状态」字段共用一套（file-filter 的 FileStatus）
export type SourceStatus = FileStatus;
export type ProjectFile = {
  id: string;
  name: string;
  owner: string;
  createdAt: number;
  status: SourceStatus;
  /** 持久化后只剩元信息（文件内容确实拿不到了）时为真，不能冒充可下载文件。 */
  contentMissing?: boolean;
  /** 演示用文件夹：名称带「文件夹名称」类标记，图标显示为黄色文件夹、名称后可展开三角，不参与下载。 */
  isFolder?: boolean;
  /** 文件夹展开后显示的子文件（仅演示数据）。 */
  children?: ProjectFile[];
  /** 内容存在浏览器文件库（IndexedDB）里，正在异步取回；期间既不冒充有内容，也不当作丢失。 */
  contentPending?: boolean;
  /**
   * 内容已经「确认提交」到浏览器文件库（事务 oncomplete 之后才置为 true）。
   * 只有它为真时，同步落盘才允许直接记「内容在文件库里」，否则只能先记元信息。
   */
  contentSaved?: boolean;
  /**
   * IndexedDB 写失败、但内容已成功读成内联 data URL。同步落盘可据此直接写 kind:"data"，
   * 不必等异步落盘才拿到真实内容 —— 这是「上传后立即刷新仍能读到」的关键。
   */
  inlineDataUrl?: string;
} & ({ blob: Blob; url?: never; size?: number } | { url: string; size: number; blob?: never });

/**
 * 从「选择文件」面板或本地文件选择得到的待导入文件。
 * blob / url 至少有一个才代表有真实内容；只有 name + size 时不能提示导入成功。
 */
export type PickedFile = { name: string; size: number; blob?: Blob; url?: string };
export type ProjectFiles = { sources: ProjectFile[]; artifacts: ProjectFile[] };

export type ProjectItem = {
  id: number;
  name: string;
  description?: string;
  instruction: string;
  pinned?: boolean;
  members?: ProjectMember[];
  files?: ProjectFiles;
  owner?: string;
  archived?: boolean;
};
