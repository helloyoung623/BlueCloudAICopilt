import { EXTENSION_PALETTE_BACKGROUNDS } from "../chat/input-tokens";

/**
 * 「技能·专家·连接器」→ 技能页的卡片内容与详情弹窗内容
 * （列表 Figma 11155:68074，详情 Figma 11170:72160）。
 * 列表布局与专家卡片一致，仅左侧换成 40px 彩色知识库图标；
 * 详情弹窗展示「工作方式」正文，右上角开关控制「使用」按钮是否可用。
 */
export type SkillCardInfo = {
  id: string;
  name: string;
  description: string;
  /** 左侧 40px 图标（底板在组件里使用 Color Base/Soft；SVG 保留原图形位置） */
  icon: string;
  /** 详情弹窗「工作方式」正文，段落之间用空行分隔 */
  howItWorks: string;
};

/** Existing icon artwork keeps its 40px viewBox; the plate is a separate semantic paint. */
export function skillIconBackground(icon: string): string | undefined {
  const match = /^\/assets\/skill-icon-0([1-8])\.svg$/.exec(icon);
  if (!match) return undefined;
  const index = Number(match[1]) - 1;
  return index === 7 ? "var(--bc-color-base-gray-soft)" : EXTENSION_PALETTE_BACKGROUNDS[index];
}

export const SKILLS: SkillCardInfo[] = [
  {
    id: "skill-knowledge-qa",
    name: "知识库问答",
    description: "检索企业知识库与文档，基于来源给出带引用的回答",
    icon: "/assets/skill-icon-01.svg",
    howItWorks:
      "在对话中直接提问，我会先理解问题意图，再检索企业知识库与项目资料，定位最相关的文档片段。\n\n回答时会按要点组织结论，并在关键信息后标注引用来源，方便你回溯原文核对。若资料不足或存在冲突，我会明确说明缺口，而不是自行编造。\n\n你可以继续追问细节、要求对比多份文档，或让我把结论整理成表格与简要摘要。",
  },
  {
    id: "skill-meeting-notes",
    name: "会议纪要",
    description: "根据会议录制或逐字稿提炼要点、结论与待办事项",
    icon: "/assets/skill-icon-02.svg",
    howItWorks:
      "提供会议录制、逐字稿或零散笔记即可开始整理。我会先识别会议主题、参与角色与讨论脉络，再提炼关键结论、分歧点和待办事项。\n\n输出会区分「已达成共识」「待确认事项」与「后续行动」，待办尽量写明负责人和时间节点；原文没有的信息会标注待补充。\n\n你还可以指定纪要的风格与长度，或让我基于纪要生成跟进邮件、任务清单。",
  },
  {
    id: "skill-doc-writing",
    name: "文档写作",
    description: "撰写、润色和改写周报、方案、邮件等各类办公文档",
    icon: "/assets/skill-icon-03.svg",
    howItWorks:
      "告诉我文档类型、目标读者和想表达的重点，我会先给出结构提纲，再逐段展开内容。\n\n支持周报、方案、总结、通知、邮件等常见办公文体，也可以粘贴草稿进行润色、改写或压缩。修改时会尽量保留原有事实与数据，只调整结构、语气和表达。\n\n完成后可按需调整正式程度、篇幅或输出格式。",
  },
  {
    id: "skill-data-analysis",
    name: "数据分析",
    description: "读取表格与数据，完成清洗、统计分析和图表解读",
    icon: "/assets/skill-icon-04.svg",
    howItWorks:
      "上传表格或粘贴数据后，我会先确认字段含义与分析目标，检查缺失值、重复和异常数据。\n\n随后进行清洗、分组统计与趋势对比，并用清晰的图表呈现关键发现。每个结论都会说明计算口径，避免误读。\n\n你也可以直接提出具体问题，例如「哪个月增长最快」「按地区拆解销售额」，我会给出对应结果与解释。",
  },
  {
    id: "skill-research",
    name: "深度调研",
    description: "联网检索多来源资料，交叉验证并输出结构化调研报告",
    icon: "/assets/skill-icon-05.svg",
    howItWorks:
      "给出调研主题或待验证的问题，我会拆解子问题并规划检索方向，从多个公开来源收集资料。\n\n对关键事实进行交叉验证，区分事实、观点与推测，并标注来源与时间。最终输出结构化的调研报告，包含背景、核心发现、对比分析、风险与建议。\n\n你可以限定时间范围、地区或行业，也可以要求聚焦某几个竞品做深入对比。",
  },
  {
    id: "skill-coding",
    name: "代码助手",
    description: "编写、解释和调试代码，辅助定位问题并给出修改建议",
    icon: "/assets/skill-icon-06.svg",
    howItWorks:
      "描述需求、粘贴报错或给出代码片段即可开始。我会先复现并定位问题，再给出原因分析和最小修改方案。\n\n支持编写新功能、解释代码逻辑、重构、补充测试与排查性能问题。修改会说明影响范围与潜在风险，方便你审查后合入。\n\n如果需要，我可以按步骤拆解任务，并给出可直接运行的示例。",
  },
  {
    id: "skill-translation",
    name: "翻译润色",
    description: "在中英文等多语言之间翻译，并按场景统一语气与表达",
    icon: "/assets/skill-icon-07.svg",
    howItWorks:
      "粘贴需要翻译或润色的文本，并告诉我目标语言与使用场景，例如邮件、产品文案或技术文档。\n\n我会在保证原意准确的前提下，统一术语与语气，让表达符合目标读者的习惯；对存在歧义的地方会给出可选译法并说明差异。\n\n支持中英日韩等多语言互译，也可以只做母语润色或风格改写。",
  },
  {
    id: "skill-email",
    name: "邮件处理",
    description: "起草、归纳和回复邮件，自动整理待办与跟进事项",
    // 7 色循环：第 8 个技能回到第 1 色蓝色（不再使用灰色 skill-icon-08）
    icon: "/assets/skill-icon-01.svg",
    howItWorks:
      "粘贴邮件内容或说明写信目的，我会帮你起草、回复、归纳或改写邮件。\n\n会先提炼对方的核心诉求与需要回应的要点，再生成结构清晰、语气得体的正文；涉及承诺、时间或金额的信息会单独列出提醒确认。\n\n对收件箱中的多封邮件，可以批量提炼待办与跟进事项，并按优先级整理。",
  },
];
