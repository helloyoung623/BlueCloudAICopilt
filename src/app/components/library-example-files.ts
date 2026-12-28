import { getAttachmentIconName } from "./attachment-file-icon";
import { startOfDay, subDays } from "date-fns";
import { formatByExtension } from "./file-filter";
import type { FileFormat } from "./file-filter";
import { DEMO_SAMPLE_LIBRARY_KEYS, DEMO_SAMPLE_TASK_TITLE } from "../chat/demo-sample-task";
import { demoSampleArtifact, demoSampleByKey } from "../preview/demo-samples";
import type { TaskArtifact } from "./task-artifacts";

// 资料库示例文件：只有演示模式用，真实模式单独接入真实文件，不混用示例。
// 单独成模块，供 library-view（列表）与 App（演示种子）共用，避免两份列表漂移。

export type LibraryFile = {
  id: string;
  name: string;
  source: string;
  modified: Date;
  size: string;
  format: FileFormat;
  icon: string;
  /** 工作台产物行：值为 Artifact id；普通文件没有这个字段。 */
  workbenchId?: string;
  cloudReport?: { conversationId: number; reportRequestKey?: string; artifact: import("./task-artifacts").TaskArtifact };
  /**
   * 演示模式的真实样例行：字节在浏览器文件库里，走应用既有的本机真实文件读取路径。
   * 与 cloudReport 分开：云端报告的改名 / 删除走账号侧接口，样例是本机数据。
   */
  demoSample?: TaskArtifact;
};

// 来源两种形式：独立任务名（如「季度经营复盘」）；项目下的任务产物「项目名称/任务名称」（如「星辰探索计划/方案评审」）。
// 后者的项目名、任务名各最多显示 5 个字，超出以 … 截断（渲染时由 formatSource 处理，title 保留完整值）。
export const exampleFileSeeds: Array<[string, string, number, string]> = [
  ["项目方案.pdf", "季度经营复盘", 0, "2.9MB"],
  ["调研报告.docx", "星辰探索计划/过去对话摘要", 3, "1.3MB"],
  ["数据统计.xlsx", "数据看板搭建", 15, "2.9MB"],
  ["演示.pptx", "蓝海创新项目/市场调研", 45, "2.9MB"],
  ["设计参考.png", "用户体验优化", 90, "1.2MB"],
  ["年度经营分析报告.pdf", "季度经营复盘", 6, "3.4MB"],
  ["会议纪要.docx", "会议待办跟进", 1, "0.8MB"],
  ["财务报表.xlsx", "年度预算编制/费用测算", 22, "1.9MB"],
  ["产品路线图规划.pptx", "产品需求评审", 38, "4.2MB"],
  ["用户调研.png", "绿洲环保行动/访谈记录", 67, "2.1MB"],
  ["合同.pdf", "合同审阅记录", 12, "1.6MB"],
  ["需求说明文档.docx", "智能客服建设/需求梳理", 4, "0.9MB"],
  ["客户名单.xlsx", "海外市场调研/线索汇总", 30, "1.1MB"],
  ["新员工入职培训材料.pptx", "培训材料整理", 58, "5.3MB"],
  ["界面截图.png", "未来城市构建/交互原型", 9, "3.7MB"],
  ["市场分析.pdf", "银河数据分析/报表导出", 27, "2.4MB"],
  ["技术方案.docx", "数据中台迁移/架构设计", 5, "1.5MB"],
  ["库存统计表.xlsx", "供应链协同/对账", 41, "0.7MB"],
  ["第三季度工作汇报.pptx", "季度经营复盘", 73, "6.1MB"],
  ["图标.png", "品牌焕新工程/视觉稿", 18, "0.5MB"],
  ["信息安全规范手册.pdf", "安全合规审计/整改清单", 33, "2.2MB"],
  ["项目计划.docx", "星辰探索计划/立项草案", 2, "1.0MB"],
  ["销售数据.xlsx", "周报自动生成", 49, "3.3MB"],
  ["竞品分析报告.pptx", "竞品调研汇总", 81, "2.8MB"],
  ["海报设计.png", "品牌焕新工程/主视觉", 25, "4.6MB"],
  ["发票扫描件.pdf", "年度预算编制/报销凭证", 7, "0.6MB"],
  ["操作手册.docx", "知识库问答", 14, "1.8MB"],
  ["排期表.xlsx", "智慧园区升级/工期排期", 36, "0.9MB"],
  ["答辩讲稿.pptx", "虚拟顾问交流", 96, "2.0MB"],
  ["流程图.png", "移动端改版/交互流程", 52, "1.4MB"],
];

/**
 * 文件 id 由文件名确定性派生：与 seeds 的增删、排序无关。
 * 演示种子按同一 id 生成锚点（demo-lib-file-<id>），所以旧关联不会因列表调整而失效。
 * 重命名只改 name、不改 id，定位关联同样保持稳定。
 */
export function libraryFileId(name: string): string {
  return `example-file:${name}`;
}

/**
 * 演示模式资料库里的真实样例行：与 public/assets/demo-samples 下的文件一一对应。
 * 来源统一指向演示样例任务，定位到消息位置能跳到那条任务里的真实文件卡片。
 */
export function makeDemoSampleLibraryFiles(): LibraryFile[] {
  const today = startOfDay(new Date());
  const files: LibraryFile[] = [];
  DEMO_SAMPLE_LIBRARY_KEYS.forEach((key, index) => {
    const sample = demoSampleByKey(key);
    if (!sample) return;
    files.push({
      id: libraryFileId(sample.name),
      name: sample.name,
      source: DEMO_SAMPLE_TASK_TITLE,
      modified: subDays(today, index),
      size: `${(sample.bytes / 1024).toFixed(1)}KB`,
      format: formatByExtension(sample.name),
      icon: getAttachmentIconName(sample.name.split(".").pop() ?? "", 24),
      demoSample: demoSampleArtifact(sample),
    });
  });
  return files;
}

export function makeExampleFiles(): LibraryFile[] {
  const today = startOfDay(new Date());
  return exampleFileSeeds.map(([name, source, daysAgo, size]) => ({
    id: libraryFileId(name),
    name,
    source,
    modified: subDays(today, daysAgo),
    size,
    format: formatByExtension(name),
    icon: getAttachmentIconName(name.split(".").pop() ?? "",24),
  }));
}
