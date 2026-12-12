// 真实历史种子快照（只读数据，不是实现）。
//
// 内容抄录自历史版本实际写进 localStorage 的演示数据，用于验证「老数据是否可安全升级」。
// 刻意不引用 library-locate.ts 的构造器：用被测实现生成测试输入，会让识别逻辑自己证明自己。
//
// 快照即持久化后的 JSON：附件已经剥离 Blob（file）与预览地址（previewUrl）。
//  ・legacy*：第 1 代种子，一份文件一条 user/ai 消息；产物/附件都是完整对象。
//  ・intermediate*：第 2 代种子，一条需求 + 一条执行过程 + N 条连续 AI 回复。

/** 第 1 代种子所在的示例文件（「季度经营复盘」任务，三份产物）。 */
export const legacyQuarterFiles = [
  { id: "example-file:项目方案.pdf", name: "项目方案.pdf", source: "季度经营复盘", size: "2.9MB" },
  { id: "example-file:年度经营分析报告.pdf", name: "年度经营分析报告.pdf", source: "季度经营复盘", size: "3.4MB" },
  { id: "example-file:第三季度工作汇报.pptx", name: "第三季度工作汇报.pptx", source: "季度经营复盘", size: "6.1MB" },
];

/** 第 1 代种子（含完整产物与附件字段，附件 size 为字节数）。 */
export const legacyQuarterMessages = [
  {
    role: "user",
    text: "上传文件：项目方案.pdf",
    instant: true,
    attachments: [{
      id: "demo-lib-file-example-file:项目方案.pdf",
      name: "项目方案.pdf",
      size: 3040870,
      extension: "pdf",
      image: false,
      status: "ready",
    }],
  },
  {
    role: "ai",
    text: "已整理文件：年度经营分析报告.pdf",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:年度经营分析报告.pdf",
      name: "年度经营分析报告.pdf",
      extension: "pdf",
      size: "3.4MB",
    }],
  },
  {
    role: "ai",
    text: "已整理文件：第三季度工作汇报.pptx",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:第三季度工作汇报.pptx",
      name: "第三季度工作汇报.pptx",
      extension: "pptx",
      size: "6.1MB",
    }],
  },
];

/** 第 2 代种子所在的示例文件（同一个「季度经营复盘」任务）。 */
export const intermediateQuarterFiles = legacyQuarterFiles.map(file => ({ ...file }));

/** 第 2 代种子：执行过程带完整的 preset.actions，产物是完整 TaskArtifact。 */
export const intermediateQuarterMessages = [
  {
    role: "user",
    text: "请协助本次工作完成「季度经营复盘」，整理所需资料并生成《项目方案.pdf》、《年度经营分析报告.pdf》、《第三季度工作汇报.pptx》。",
    instant: true,
  },
  {
    role: "process",
    text: "",
    instant: true,
    controlledProcess: true,
    thinking: false,
    preset: {
      running: "正在生成「季度经营复盘」相关产物",
      title: "季度经营复盘交付",
      actions: [
        { label: "明确「季度经营复盘」的目标与范围", icon: "react-read" },
        { label: "核对资料口径与已有数据", icon: "react-analyze" },
        { label: "拟定交付结构与内容要点", icon: "react-generate" },
        { label: "排版并渲染演示页", icon: "react-execute" },
        { label: "检查内容一致性与格式", icon: "react-check" },
        { label: "输出可下载产物", icon: "react-summarize" },
      ],
    },
    progress: { shown: 6, batchStart: 6 },
  },
  {
    role: "ai",
    text: "已按需求完成资料梳理，先输出《项目方案.pdf》。其余内容继续整理中。",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:项目方案.pdf",
      name: "项目方案.pdf",
      extension: "pdf",
      size: "2.9MB",
    }],
  },
  {
    role: "ai",
    text: "接着整理《年度经营分析报告.pdf》。其余内容继续整理中。",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:年度经营分析报告.pdf",
      name: "年度经营分析报告.pdf",
      extension: "pdf",
      size: "3.4MB",
    }],
  },
  {
    role: "ai",
    text: "最后补齐《第三季度工作汇报.pptx》。以上产物已生成完毕，可在资料库查看。",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:第三季度工作汇报.pptx",
      name: "第三季度工作汇报.pptx",
      extension: "pptx",
      size: "6.1MB",
    }],
  },
];

/** 第 2 代种子里的表格任务：执行过程会多一步「整理数据与核对统计口径」。 */
export const intermediateSheetFiles = [
  { id: "example-file:数据统计.xlsx", name: "数据统计.xlsx", source: "数据看板搭建", size: "2.9MB" },
];

export const intermediateSheetMessages = [
  {
    role: "user",
    text: "请协助本次工作完成「数据看板搭建」，整理所需资料并生成《数据统计.xlsx》。",
    instant: true,
  },
  {
    role: "process",
    text: "",
    instant: true,
    controlledProcess: true,
    thinking: false,
    preset: {
      running: "正在生成「数据看板搭建」相关产物",
      title: "数据看板搭建交付",
      actions: [
        { label: "明确「数据看板搭建」的目标与范围", icon: "react-read" },
        { label: "核对资料口径与已有数据", icon: "react-analyze" },
        { label: "拟定交付结构与内容要点", icon: "react-generate" },
        { label: "整理数据与核对统计口径", icon: "react-execute" },
        { label: "检查内容一致性与格式", icon: "react-check" },
        { label: "输出可下载产物", icon: "react-summarize" },
      ],
    },
    progress: { shown: 6, batchStart: 6 },
  },
  {
    role: "ai",
    text: "已按需求完成资料梳理，先输出《数据统计.xlsx》。以上产物已生成完毕，可在资料库查看。",
    instant: true,
    artifacts: [{
      id: "demo-lib-file-example-file:数据统计.xlsx",
      name: "数据统计.xlsx",
      extension: "xlsx",
      size: "2.9MB",
    }],
  },
];

/** 早期版本用的受控标记是 controlled，其余字段与第 2 代种子一致。 */
export const intermediateQuarterMessagesWithControlled = intermediateQuarterMessages.map(message => {
  if (message.role !== "process") return message;
  const { controlledProcess, ...rest } = message;
  return { ...rest, controlled: true };
});

/**
 * 用户点开过该任务后再次落盘的形态：应用会给每条消息补上 needsTypewriter: false。
 * 这属于展示标记，不改内容，仍应被认作「未被修改」。
 */
export const withTypewriterFlags = messages => messages.map(message => ({ ...message, needsTypewriter: false }));
