// attachment-picker.tsx 的 EXAMPLE_FILES 文件名（顺序一致），供生成器与项目文件共用。
export const EXAMPLE_FILE_NAMES = [
  "项目现场照片.jpeg",
  "项目方案与实施计划.pdf",
  "项目资料索引.html",
  "项目进展通知.eml",
  "项目交付说明.pdf",
];

// 演示模式项目「来源 / 产物」的补充样例名单：[文件名, 大小, 距今天数]。
// 与上面 5 条合计 30 条，日期分散在近 100 天内，便于验证「近 7 天 / 近 30 天 / 自定义」筛选的真实响应。
// 单独成模块，让生成同格式真实合成字节的脚本（scripts/generate-project-demo-files.mjs）
// 与组件共用同一份名单，避免文件名漂移。
export const EXTRA_SOURCE_SEEDS: Array<[string, number, number]> = [
  ["需求确认纪要.docx", kb(128), 9],
  ["立项评审材料.pptx", mb(4.6), 12],
  ["预算明细表.xlsx", kb(320), 15],
  ["供应商报价单.pdf", kb(880), 18],
  ["竞品调研报告.pdf", mb(2.4), 21],
  ["用户访谈记录.docx", kb(96), 24],
  ["项目里程碑计划.xlsx", kb(210), 28],
  ["视觉规范说明.pdf", mb(3.1), 31],
  ["会议录音转写.md", kb(42), 34],
  ["风险登记表.xlsx", kb(156), 38],
  ["数据字典.csv", kb(64), 41],
  ["接口联调说明.md", kb(28), 45],
  ["测试用例清单.xlsx", kb(480), 49],
  ["上线检查清单.docx", kb(88), 52],
  ["项目周报第8期.pdf", kb(720), 56],
  ["项目周报第9期.pdf", kb(760), 60],
  ["合同扫描件.pdf", mb(1.8), 64],
  ["采购清单.xlsx", kb(132), 68],
  ["培训课件.pptx", mb(6.2), 72],
  ["现场验收单.jpeg", mb(2.1), 76],
  ["环境配置说明.md", kb(36), 80],
  ["安全评估报告.pdf", mb(1.4), 84],
  ["满意度问卷结果.csv", kb(96), 88],
  ["结项申请.docx", kb(74), 92],
  ["复盘会议纪要.docx", kb(110), 96],
];

// 产物补充样例：同样补到 30 条
export const EXTRA_ARTIFACT_SEEDS: Array<[string, number, number]> = [
  ["项目方案初稿.docx", kb(320), 9],
  ["需求拆解清单.xlsx", kb(180), 12],
  ["竞品对比分析.pptx", mb(3.4), 15],
  ["用户画像报告.pdf", mb(1.6), 18],
  ["原型交互说明.md", kb(48), 21],
  ["数据看板截图.png", mb(1.2), 24],
  ["里程碑甘特图.xlsx", kb(260), 28],
  ["风险评估表.xlsx", kb(150), 31],
  ["技术选型对比.docx", kb(210), 34],
  ["接口文档.pdf", kb(940), 38],
  ["测试报告.docx", kb(380), 41],
  ["性能压测结果.xlsx", kb(420), 45],
  ["上线公告.md", kb(18), 49],
  ["培训手册.pdf", mb(2.8), 52],
  ["运营数据周报.xlsx", kb(300), 56],
  ["用户反馈汇总.csv", kb(120), 60],
  ["需求变更记录.docx", kb(140), 64],
  ["架构设计图.png", kb(860), 68],
  ["部署手册.md", kb(60), 72],
  ["复盘报告.pptx", mb(2.2), 76],
  ["成本核算表.xlsx", kb(240), 80],
  ["供应商对比.pdf", mb(1.3), 84],
  ["质量检查表.xlsx", kb(170), 88],
  ["演示脚本.docx", kb(90), 92],
  ["知识沉淀文档.md", kb(72), 96],
];

function kb(value: number) { return Math.round(value * 1024); }
function mb(value: number) { return Math.round(value * 1024 * 1024); }
