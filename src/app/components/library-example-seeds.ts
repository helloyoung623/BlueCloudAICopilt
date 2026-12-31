// 演示资料库的示例文件名单：文件名、来源任务/项目、距今天数、历史大小文案。
//
// #256 已上线的原始演示数据保持不增删、不改序、不改名；后续经确认的样例只追加，
// 文件 id 与资料库行 id、来源任务锚点都由文件名确定性派生。
//
// 单独成模块有两个原因：
// ・资料库列表（components/library-example-files）与生成真实文件字节的脚本
//   （scripts/generate-demo-files.mjs）共用同一份名单，避免两处漂移；
// ・这个模块不依赖 React / DOM，Node 单测可以直接 import。
//
// 第 4 列是**历史大小文案**（当年种子写进 localStorage 的那一版，例如 2.9MB）。
// 它只用于「老数据是否可安全升级」的逐字段比较：老落盘数据里的产物写的是这些文案，
// 换了真实字节数之后仍要认得出「用户没改过」，才敢升级成现在的样子。
// 界面与新种子一律用真实字节数，不用这一列。
// 新增的多文件交付任务：同一条 AI 回复里展示全部产物。
export const DEMO_ARTIFACT_BUNDLES = [
  { title: "会议待办跟进", files: ["项目周会纪要.docx", "项目周会行动清单.xlsx"] },
  { title: "星辰探索计划/立项草案", files: ["项目启动章程.docx", "项目里程碑计划.xlsx", "项目启动汇报.pptx"] },
  { title: "季度经营复盘", files: ["月度经营复盘摘要.docx", "月度销售统计.xlsx", "月度费用统计.xlsx", "月度客户分析.docx", "月度风险清单.xlsx", "下月经营行动计划.docx", "月度经营数据汇报.pptx", "月度经营复盘报告.pdf"] },
] as const;
export function isDemoArtifactBundle(source: string) {
  return DEMO_ARTIFACT_BUNDLES.some(bundle => bundle.title === source);
}
export function isDemoBundleFile(source: string, name: string) {
  return DEMO_ARTIFACT_BUNDLES.some(bundle => bundle.title === source && bundle.files.some(file => file === name));
}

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
  // 下面两行是经确认后追加的邮件样例（EML / Outlook MSG）：接在原名单末尾，
  // 原 30 行的文件名、顺序、来源任务都不动。同一消息多图组没有追加。
  // 新增的文件没有历史大小文案（老落盘数据里不存在它们），留空即可。
  ["合同审阅邮件.eml", "合同审阅记录", 10, ""],
  ["合同审阅来函.msg", "合同审阅记录", 4, ""],
  ...DEMO_ARTIFACT_BUNDLES.flatMap(bundle => bundle.files.map<[string, string, number, string]>(name => [name, bundle.title, 0, ""])),
];

/**
 * 文件 id 由文件名确定性派生：与 seeds 的增删、排序无关。
 * 演示种子按同一 id 生成锚点（demo-lib-file-<id>），所以旧关联不会因列表调整而失效。
 * 重命名只改 name、不改 id，定位关联同样保持稳定。
 */
export function libraryFileId(name: string): string {
  return `example-file:${name}`;
}
