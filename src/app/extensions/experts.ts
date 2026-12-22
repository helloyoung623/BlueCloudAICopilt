/**
 * 「技能·专家·连接器」→ 专家页的卡片内容（Figma 11137:66455）。
 * 当前只做静态展示：右侧「+ / …」仅按设计稿区分样式，不绑定交互。
 */
export type ExpertCardInfo = {
  id: string;
  name: string;
  description: string;
  /** 左侧 32px 圆角方块里的 16px 学位帽图标 */
  icon: string;
  /** 图标底板颜色（取自设计稿四个卡片的色块） */
  iconBg: string;
  /** 右侧操作图标：+ 或 … */
  action: "add" | "more";
};

/**
 * 图标按设计稿 8 色循环（蓝/青/绿/红/黄/紫/橙/灰），学位帽形状不变、只换颜色。
 * 索引 0-7 用 8 色，8-11 重复前 4 色。
 */
const CAP_ICONS = [
  "/assets/palette-cap-01.svg",
  "/assets/palette-cap-02.svg",
  "/assets/palette-cap-03.svg",
  "/assets/palette-cap-04.svg",
  "/assets/palette-cap-05.svg",
  "/assets/palette-cap-06.svg",
  "/assets/palette-cap-07.svg",
  "/assets/palette-cap-08.svg",
];
const CAP_ICON_BG = [
  "#ebf4ff", "#e6fffb", "#f0fdf4", "#fef0f0",
  "#fefce0", "#f5f3ff", "#fff7ed", "#f2f2f2",
];

export const EXPERTS: ExpertCardInfo[] = [
  {
    id: "m365",
    name: "Microsoft 365 专家",
    description: "连接 Microsoft 365 服务，管理邮件、日历、文件和 Teams 协作等",
    icon: CAP_ICONS[0],
    iconBg: CAP_ICON_BG[0],
    action: "add",
  },
  {
    id: "dingtalk",
    name: "钉钉专家",
    description: "连接钉钉，管理日历、联系人、群聊、任务和审批等",
    icon: CAP_ICONS[1],
    iconBg: CAP_ICON_BG[1],
    action: "more",
  },
  {
    id: "wecom",
    name: "企业微信专家",
    description: "连接企业微信，按实际授权使用文档、日程、会议、待办、邮件、微盘和通讯录等办公能力",
    icon: CAP_ICONS[2],
    iconBg: CAP_ICON_BG[2],
    action: "more",
  },
  {
    id: "tencent-meeting",
    name: "腾讯会议专家",
    description: "通过腾讯会议 CLI（tmeet）完成会议管理、录制搜索、纪要待办读取、参会报告及会中控制等",
    icon: CAP_ICONS[3],
    iconBg: CAP_ICON_BG[3],
    action: "add",
  },
  {
    id: "feishu",
    name: "飞书专家",
    description: "连接飞书，管理消息、文档、日历、多维表格和审批等办公能力",
    icon: CAP_ICONS[4],
    iconBg: CAP_ICON_BG[4],
    action: "add",
  },
  {
    id: "slack",
    name: "Slack 专家",
    description: "连接 Slack，管理频道消息、文件共享和团队沟通协作",
    icon: CAP_ICONS[5],
    iconBg: CAP_ICON_BG[5],
    action: "more",
  },
  {
    id: "notion",
    name: "Notion 专家",
    description: "连接 Notion，检索与整理知识库页面、数据库和团队文档",
    icon: CAP_ICONS[6],
    iconBg: CAP_ICON_BG[6],
    action: "more",
  },
  {
    id: "github",
    name: "GitHub 专家",
    description: "连接 GitHub，管理仓库、代码、Issue 和 Pull Request 等研发协作",
    icon: CAP_ICONS[7],
    iconBg: CAP_ICON_BG[7],
    action: "add",
  },
  {
    id: "jira",
    name: "Jira 专家",
    description: "连接 Jira，查询和管理需求、缺陷、迭代与项目进度",
    icon: CAP_ICONS[0],
    iconBg: CAP_ICON_BG[0],
    action: "more",
  },
  {
    id: "confluence",
    name: "Confluence 专家",
    description: "连接 Confluence，检索和编辑团队知识库与协作文档",
    icon: CAP_ICONS[1],
    iconBg: CAP_ICON_BG[1],
    action: "more",
  },
  {
    id: "trello",
    name: "Trello 专家",
    description: "连接 Trello，管理看板、卡片和任务流转",
    icon: CAP_ICONS[2],
    iconBg: CAP_ICON_BG[2],
    action: "add",
  },
  {
    id: "zoom",
    name: "Zoom 专家",
    description: "连接 Zoom，安排会议、查询录制和参会记录",
    icon: CAP_ICONS[3],
    iconBg: CAP_ICON_BG[3],
    action: "add",
  },
];
