/**
 * 「技能·专家·连接器」→ 技能页的卡片内容（Figma 11155:68074 的布局 + 8 个示例技能）。
 * 布局与专家卡片一致，仅左侧换成 40px 彩色知识库图标；
 * 右侧「+」与专家卡片一样只做静态展示，不绑定交互。
 */
export type SkillCardInfo = {
  id: string;
  name: string;
  description: string;
  /** 左侧 40px 图标（含 8px 圆角底色，SVG 自带背景色） */
  icon: string;
};

export const SKILLS: SkillCardInfo[] = [
  {
    id: "skill-knowledge-qa",
    name: "知识库问答",
    description: "检索企业知识库与文档，基于来源给出带引用的回答",
    icon: "/assets/skill-icon-01.svg",
  },
  {
    id: "skill-meeting-notes",
    name: "会议纪要",
    description: "根据会议录制或逐字稿提炼要点、结论与待办事项",
    icon: "/assets/skill-icon-02.svg",
  },
  {
    id: "skill-doc-writing",
    name: "文档写作",
    description: "撰写、润色和改写周报、方案、邮件等各类办公文档",
    icon: "/assets/skill-icon-03.svg",
  },
  {
    id: "skill-data-analysis",
    name: "数据分析",
    description: "读取表格与数据，完成清洗、统计分析和图表解读",
    icon: "/assets/skill-icon-04.svg",
  },
  {
    id: "skill-research",
    name: "深度调研",
    description: "联网检索多来源资料，交叉验证并输出结构化调研报告",
    icon: "/assets/skill-icon-05.svg",
  },
  {
    id: "skill-coding",
    name: "代码助手",
    description: "编写、解释和调试代码，辅助定位问题并给出修改建议",
    icon: "/assets/skill-icon-06.svg",
  },
  {
    id: "skill-translation",
    name: "翻译润色",
    description: "在中英文等多语言之间翻译，并按场景统一语气与表达",
    icon: "/assets/skill-icon-07.svg",
  },
  {
    id: "skill-email",
    name: "邮件处理",
    description: "起草、归纳和回复邮件，自动整理待办与跟进事项",
    // 7 色循环：第 8 个技能回到第 1 色蓝色（不再使用灰色 skill-icon-08）
    icon: "/assets/skill-icon-01.svg",
  },
];
