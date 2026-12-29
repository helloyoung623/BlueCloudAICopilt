import { EXTENSION_PALETTE_BACKGROUNDS } from "../chat/input-tokens";

/**
 * 「技能·专家·连接器」→ 专家页的卡片内容与详情弹窗内容
 * （列表 Figma 11137:66455，详情 Figma 11162:68864）。
 * 卡片右侧无常显按钮，hover 出现「对话」按钮（tips「使用」，点击直接把专家加入输入框）；
 * 点击卡片打开详情弹窗，弹窗内展示专家说明、关联连接器与关联技能。
 */
export type ExpertCardInfo = {
  id: string;
  name: string;
  description: string;
  /** 左侧 40px 圆角方块里的学位帽图标 */
  icon: string;
  /** 图标底板颜色（取自设计稿卡片的色块） */
  iconBg: string;
  /** 设计稿中的历史图标类型；卡片操作已统一为 hover「对话」按钮 */
  action: "add" | "more";
  /** 详情弹窗正文，段落之间用空行分隔 */
  detail: string;
  /** 关联的连接器 id（对应 connectors-store 的 CONNECTORS） */
  connectorIds: string[];
  /** 关联的技能 id（对应 skills 的 SKILLS） */
  skillIds: string[];
};

/**
 * 图标按设计稿 7 色循环（蓝/青/绿/红/黄/紫/橙），学位帽形状不变、只换颜色。
 * 索引按 7 取模：0-6 用 7 色，7-11 重复前 5 色。
 */
const CAP_ICONS = [
  "/assets/palette-cap-01.svg",
  "/assets/palette-cap-02.svg",
  "/assets/palette-cap-03.svg",
  "/assets/palette-cap-04.svg",
  "/assets/palette-cap-05.svg",
  "/assets/palette-cap-06.svg",
  "/assets/palette-cap-07.svg",
];
const CAP_ICON_BG = EXTENSION_PALETTE_BACKGROUNDS;

export const EXPERTS: ExpertCardInfo[] = [
  {
    id: "m365",
    name: "Microsoft 365 专家",
    description: "连接 Microsoft 365 服务，管理邮件、日历、文件和 Teams 协作等",
    icon: CAP_ICONS[0],
    iconBg: CAP_ICON_BG[0],
    action: "add",
    detail:
      "连接 Microsoft 365 后，我可以帮你处理 Outlook 邮件、Teams 消息与会议，以及 OneDrive 和 SharePoint 中的文件。\n\n常见用法包括：归纳未读邮件并起草回复、整理会议邀请与日程、在 OneDrive 或 SharePoint 中检索文档并提炼要点，以及把跨应用的信息汇总成周报。所有操作都基于你实际授权的服务范围。",
    connectorIds: ["m365"],
    skillIds: ["skill-email", "skill-doc-writing"],
  },
  {
    id: "dingtalk",
    name: "钉钉专家",
    description: "连接钉钉，管理日历、联系人、群聊、任务和审批等",
    icon: CAP_ICONS[1],
    iconBg: CAP_ICON_BG[1],
    action: "more",
    detail:
      "连接钉钉后，我可以帮你在聊天、日程、任务和审批之间流转信息。\n\n你可以让我汇总群聊里的待办与结论、查询或安排日程、创建与跟进任务，或者整理待审批事项并提醒关键节点。涉及发送消息、创建任务或提交审批等写操作时，我会先向你确认再执行。",
    connectorIds: ["dingtalk"],
    skillIds: ["skill-meeting-notes", "skill-doc-writing"],
  },
  {
    id: "wecom",
    name: "企业微信专家",
    description: "连接企业微信，按实际授权使用文档、日程、会议、待办、邮件、微盘和通讯录等办公能力",
    icon: CAP_ICONS[2],
    iconBg: CAP_ICON_BG[2],
    action: "more",
    detail:
      "连接企业微信后，我会按你实际授权的范围使用文档、日程、会议、待办、邮件、微盘和通讯录等能力。\n\n例如：根据会议纪要生成待办并同步到日程、在微盘或文档中查找资料并整理摘要、汇总项目群里的关键讨论，以及起草对外沟通邮件。",
    connectorIds: ["wecom"],
    skillIds: ["skill-doc-writing", "skill-meeting-notes"],
  },
  {
    id: "tencent-meeting",
    name: "腾讯会议专家",
    description: "通过腾讯会议 CLI（tmeet）完成会议管理、录制搜索、纪要待办读取、参会报告及会中控制等",
    icon: CAP_ICONS[3],
    iconBg: CAP_ICON_BG[3],
    action: "add",
    detail:
      "通过腾讯会议 CLI（tmeet），我可以完成会议管理、录制搜索、纪要/待办/逐字稿读取、分享与权限申请、参会报告、会中控制、事件订阅以及应用配置等操作。\n\n通讯录只用于已有会议或录制动作的身份解析，不用于通用查人。当你提到开会、改会、取消会议、找会议或录制、要纪要或逐字稿、邀请参会人、查参会记录时，可以直接说明需求。",
    connectorIds: ["tencent-meeting"],
    skillIds: ["skill-meeting-notes", "skill-research"],
  },
  {
    id: "feishu",
    name: "飞书专家",
    description: "连接飞书，管理消息、文档、日历、多维表格和审批等办公能力",
    icon: CAP_ICONS[4],
    iconBg: CAP_ICON_BG[4],
    action: "add",
    detail:
      "连接飞书后，我可以帮你在消息、云文档、日历、多维表格和审批之间协同处理工作。\n\n你可以让我根据群聊结论生成文档、查询和安排日程、整理多维表格中的项目进展，或汇总待审批事项。所有写操作都会先说明将修改的对象与内容。",
    connectorIds: ["feishu"],
    skillIds: ["skill-doc-writing", "skill-meeting-notes"],
  },
  {
    id: "slack",
    name: "Slack 专家",
    description: "连接 Slack，管理频道消息、文件共享和团队沟通协作",
    icon: CAP_ICONS[5],
    iconBg: CAP_ICON_BG[5],
    action: "more",
    detail:
      "连接 Slack 后，我可以帮你跟进频道消息、检索历史讨论和整理共享文件。\n\n常见用法包括：归纳某个频道的讨论要点与待办、起草回复或公告、跨频道收集同一主题的信息，以及把重要结论整理成简洁摘要。",
    connectorIds: [],
    skillIds: ["skill-translation", "skill-email"],
  },
  {
    id: "notion",
    name: "Notion 专家",
    description: "连接 Notion，检索与整理知识库页面、数据库和团队文档",
    icon: CAP_ICONS[6],
    iconBg: CAP_ICON_BG[6],
    action: "more",
    detail:
      "连接 Notion 后，我可以帮你检索知识库页面、数据库与团队文档，并把零散信息整理成结构清晰的页面。\n\n你可以让我基于现有页面回答问题并标注出处、汇总多个页面的要点、补全文档大纲，或把会议结论整理成可执行的行动项。",
    connectorIds: [],
    skillIds: ["skill-knowledge-qa", "skill-research"],
  },
  {
    id: "github",
    name: "GitHub 专家",
    description: "连接 GitHub，管理仓库、代码、Issue 和 Pull Request 等研发协作",
    icon: CAP_ICONS[0],
    iconBg: CAP_ICON_BG[0],
    action: "add",
    detail:
      "连接 GitHub 后，我可以帮你查询仓库代码、梳理 Issue 与 Pull Request，并辅助完成研发协作。\n\n例如：总结待评审 PR 的改动与风险、根据 Issue 描述定位相关代码、整理版本变更说明，或把问题排查过程记录成清晰的评论。",
    connectorIds: [],
    skillIds: ["skill-coding", "skill-research"],
  },
  {
    id: "jira",
    name: "Jira 专家",
    description: "连接 Jira，查询和管理需求、缺陷、迭代与项目进度",
    icon: CAP_ICONS[1],
    iconBg: CAP_ICON_BG[1],
    action: "more",
    detail:
      "连接 Jira 后，我可以帮你查询和管理需求、缺陷、迭代与项目进度。\n\n你可以让我汇总当前迭代的风险项、按负责人整理未关闭缺陷、根据讨论内容起草任务描述，或生成阶段性的项目进展报告。",
    connectorIds: [],
    skillIds: ["skill-data-analysis", "skill-doc-writing"],
  },
  {
    id: "confluence",
    name: "Confluence 专家",
    description: "连接 Confluence，检索和编辑团队知识库与协作文档",
    icon: CAP_ICONS[2],
    iconBg: CAP_ICON_BG[2],
    action: "more",
    detail:
      "连接 Confluence 后，我可以帮你检索团队知识库、整理页面结构并维护协作文档。\n\n你可以让我基于多个页面回答问题、发现文档中的过期或冲突信息、起草新页面大纲，或把项目复盘整理成规范文档。",
    connectorIds: [],
    skillIds: ["skill-knowledge-qa", "skill-doc-writing"],
  },
  {
    id: "trello",
    name: "Trello 专家",
    description: "连接 Trello，管理看板、卡片和任务流转",
    icon: CAP_ICONS[3],
    iconBg: CAP_ICON_BG[3],
    action: "add",
    detail:
      "连接 Trello 后，我可以帮你看板中的卡片、列表和任务流转。\n\n你可以让我汇总各列表的阻塞项与临期卡片、把讨论结论拆成可执行卡片、按优先级整理待办，或生成当前看板的进度概览。",
    connectorIds: [],
    skillIds: ["skill-meeting-notes", "skill-data-analysis"],
  },
  {
    id: "zoom",
    name: "Zoom 专家",
    description: "连接 Zoom，安排会议、查询录制和参会记录",
    icon: CAP_ICONS[4],
    iconBg: CAP_ICON_BG[4],
    action: "add",
    detail:
      "连接 Zoom 后，我可以帮你安排会议、查询录制与参会记录，并把会议信息继续整理成纪要或跟进事项。\n\n你可以让我根据议题推荐会议时长与议程、查找历史录制并提炼要点，或汇总某段时间的参会情况。",
    connectorIds: [],
    skillIds: ["skill-meeting-notes", "skill-email"],
  },
];
