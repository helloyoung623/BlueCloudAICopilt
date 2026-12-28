// 演示模式「原有示例文件」的真实字节目录。
//
// 这些文件就是 #256 已上线的演示资料库那 30 个文件：文件名、来源任务、文件 id、
// 列表顺序都没变，只是把原来只有名字的占位内容换成了真实可解析的同格式字节。
//
// 关键约定：资料库那一行与来源任务里的产物卡片读的是同一份字节 ——
// 两边用的都是同一个 artifact id（demo-lib-file-<文件 id>），也就落到浏览器文件库的同一个键，
// 不会「各造一个文件」。
//
// 字节来自 public/assets/demo-files/，由 scripts/generate-demo-files.mjs 生成；
// 目录里的字节数必须等于磁盘上文件的大小（src/app/preview/demo-files.test.mjs 守着这条）。
//
// 这个模块只放数据与纯函数，不碰 DOM 与存储：Node 单测可以直接 import。

import { artifactExtension, demoLibraryFileRef } from "../components/library-locate.ts";
import { libraryFileId } from "../components/library-example-seeds.ts";
import { formatFileSize } from "../components/file-size.ts";
import type { TaskArtifact } from "../components/task-artifacts";

export type DemoFile = {
  /** 资料库里的原始文件名（显示名、下载名都是它） */
  name: string;
  /** public/assets/demo-files 下的文件名 */
  slug: string;
  /** 真实字节数 */
  bytes: number;
  mime: string;
};

/** 演示模式原有的 30 个示例文件（顺序与资料库列表一致）。 */
export const DEMO_FILES: DemoFile[] = [
{ name: "项目方案.pdf", slug: "demo-file-01.pdf", bytes: 22355, mime: "application/pdf" },
{ name: "调研报告.docx", slug: "demo-file-02.docx", bytes: 10804, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "数据统计.xlsx", slug: "demo-file-03.xlsx", bytes: 3359, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "演示.pptx", slug: "demo-file-04.pptx", bytes: 3551, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "设计参考.png", slug: "demo-file-05.png", bytes: 8846, mime: "image/png" },
{ name: "年度经营分析报告.pdf", slug: "demo-file-06.pdf", bytes: 22723, mime: "application/pdf" },
{ name: "会议纪要.docx", slug: "demo-file-07.docx", bytes: 10758, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "财务报表.xlsx", slug: "demo-file-08.xlsx", bytes: 3378, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "产品路线图规划.pptx", slug: "demo-file-09.pptx", bytes: 3558, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "用户调研.png", slug: "demo-file-10.png", bytes: 9661, mime: "image/png" },
{ name: "合同.pdf", slug: "demo-file-11.pdf", bytes: 21673, mime: "application/pdf" },
{ name: "需求说明文档.docx", slug: "demo-file-12.docx", bytes: 10779, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "客户名单.xlsx", slug: "demo-file-13.xlsx", bytes: 3381, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "新员工入职培训材料.pptx", slug: "demo-file-14.pptx", bytes: 3556, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "界面截图.png", slug: "demo-file-15.png", bytes: 9018, mime: "image/png" },
{ name: "市场分析.pdf", slug: "demo-file-16.pdf", bytes: 22633, mime: "application/pdf" },
{ name: "技术方案.docx", slug: "demo-file-17.docx", bytes: 10779, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "库存统计表.xlsx", slug: "demo-file-18.xlsx", bytes: 3376, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "第三季度工作汇报.pptx", slug: "demo-file-19.pptx", bytes: 3559, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "图标.png", slug: "demo-file-20.png", bytes: 3314, mime: "image/png" },
{ name: "信息安全规范手册.pdf", slug: "demo-file-21.pdf", bytes: 23096, mime: "application/pdf" },
{ name: "项目计划.docx", slug: "demo-file-22.docx", bytes: 10782, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "销售数据.xlsx", slug: "demo-file-23.xlsx", bytes: 3363, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "竞品分析报告.pptx", slug: "demo-file-24.pptx", bytes: 3553, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "海报设计.png", slug: "demo-file-25.png", bytes: 9215, mime: "image/png" },
{ name: "发票扫描件.pdf", slug: "demo-file-26.pdf", bytes: 23359, mime: "application/pdf" },
{ name: "操作手册.docx", slug: "demo-file-27.docx", bytes: 10760, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
{ name: "排期表.xlsx", slug: "demo-file-28.xlsx", bytes: 3371, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
{ name: "答辩讲稿.pptx", slug: "demo-file-29.pptx", bytes: 3551, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
{ name: "流程图.png", slug: "demo-file-30.png", bytes: 9355, mime: "image/png" },
{ name: "合同审阅邮件.eml", slug: "demo-file-31.eml", bytes: 1698, mime: "message/rfc822" },
{ name: "合同审阅来函.msg", slug: "demo-file-32.msg", bytes: 6656, mime: "application/vnd.ms-outlook" },
];

const byFileId = new Map(DEMO_FILES.map(file => [libraryFileId(file.name), file]));
const byName = new Map(DEMO_FILES.map(file => [file.name, file]));
const byArtifactId = new Map(DEMO_FILES.map(file => [demoLibraryFileRef(libraryFileId(file.name)), file]));

/** 按资料库文件 id（example-file:<name>）取演示文件。 */
export function demoFileById(fileId: string): DemoFile | undefined {
  return byFileId.get(fileId);
}

/** 按文件名取演示文件。 */
export function demoFileByName(name: string): DemoFile | undefined {
  return byName.get(name);
}

/** 按产物 id（demo-lib-file-<文件 id>）取演示文件：资料库行与任务产物卡片用的都是它。 */
export function demoFileByArtifactId(artifactId: string): DemoFile | undefined {
  return byArtifactId.get(artifactId);
}

/** 这个产物 id 是不是演示模式原有示例文件的产物。 */
export function isDemoFileArtifactId(artifactId: string): boolean {
  return byArtifactId.has(artifactId);
}

/** 真实字节在静态资源里的位置。 */
export function demoFileAssetUrl(file: DemoFile): string {
  return `/assets/demo-files/${file.slug}`;
}

/**
 * 演示文件对应的产物卡片：id 与来源任务里的产物完全一致，
 * 所以资料库那一行和任务里的卡片读的是同一份字节。
 */
export function demoFileArtifact(fileId: string): TaskArtifact | undefined {
  const file = byFileId.get(fileId);
  if (!file) return undefined;
  return {
    id: demoLibraryFileRef(fileId),
    name: file.name,
    extension: artifactExtension(file.name),
    size: formatFileSize(file.bytes),
  };
}

// 演示文件的大小是派生值：种子按真实字节数写入；老落盘数据保留原样不改写
// （「用户改过就保留原样」是演示数据的既有约定），只在旧种子升级比较时用历史文案对齐。