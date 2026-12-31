import { getAttachmentIconName } from "./attachment-file-icon";
import { startOfDay, subDays } from "date-fns";
import { formatByExtension } from "./file-filter";
import type { FileFormat } from "./file-filter";
import { demoFileArtifact } from "../preview/demo-files";
import { exampleFileSeeds, libraryFileId } from "./library-example-seeds";
import type { TaskArtifact } from "./task-artifacts";

// 资料库示例文件：只有演示模式用，真实模式单独接入真实文件，不混用示例。
// 单独成模块，供 library-view（列表）与 App（演示种子）共用，避免两份列表漂移。
//
// #256 原始演示数据保持不变，后续经确认的样例按顺序追加；
// 每个文件现在有真实的同格式字节（public/assets/demo-files/），大小按真实字节核对。
// demoFile 是这份文件对应的产物引用：id 与来源任务里的产物卡片完全一致，
// 所以资料库这一行和任务里的卡片读的是同一份字节。

export { exampleFileSeeds, libraryFileId } from "./library-example-seeds";

export type LibraryFile = {
  id: string;
  name: string;
  source: string;
  modified: Date;
  size: string;
  /**
   * 历史大小文案（当年种子写进 localStorage 的那一版）。
   * 只用于「老数据是否可安全升级」的逐字段比较，界面与新种子用真实字节数。
   */
  legacySize?: string;
  format: FileFormat;
  icon: string;
  /** 工作台产物行：值为 Artifact id；普通文件没有这个字段。 */
  workbenchId?: string;
  cloudReport?: { conversationId: number; reportRequestKey?: string; artifact: import("./task-artifacts").TaskArtifact };
  /**
   * 演示模式这一行对应的真实产物：字节在演示模式的浏览器文件库里（按需取回）。
   * 与 cloudReport 分开：云端报告的改名 / 删除走账号侧接口，演示文件是本机数据。
   */
  demoFile?: TaskArtifact;
  /** Managed local output with the real original task artifact ID. */
  localArtifact?: TaskArtifact;
  localConversationId?: number;
};

export function makeExampleFiles(): LibraryFile[] {
  const today = startOfDay(new Date());
  return exampleFileSeeds.map(([name, source, daysAgo, legacySize]) => {
    const id = libraryFileId(name);
    return {
      id,
      name,
      source,
      modified: subDays(today, daysAgo),
      // 大小按真实字节算，不写假的 MB 数。
      size: demoFileArtifact(id)?.size ?? "",
      legacySize: legacySize || undefined,
      format: formatByExtension(name),
      icon: getAttachmentIconName(name.split(".").pop() ?? "",24),
      demoFile: demoFileArtifact(id),
    };
  });
}
