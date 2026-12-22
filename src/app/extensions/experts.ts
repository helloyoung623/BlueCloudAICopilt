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

export const EXPERTS: ExpertCardInfo[] = [
  {
    id: "m365",
    name: "Microsoft 365 专家",
    description: "连接 Microsoft 365 服务，管理邮件、日历、文件和 Teams 协作等",
    icon: "/assets/expert-icon-m365.svg",
    iconBg: "#ebf4ff",
    action: "add",
  },
  {
    id: "dingtalk",
    name: "钉钉专家",
    description: "连接钉钉，管理日历、联系人、群聊、任务和审批等",
    icon: "/assets/expert-icon-dingtalk.svg",
    iconBg: "#e6fffb",
    action: "more",
  },
  {
    id: "wecom",
    name: "企业微信专家",
    description: "连接企业微信，按实际授权使用文档、日程、会议、待办、邮件、微盘和通讯录等办公能力",
    icon: "/assets/expert-icon-wecom.svg",
    iconBg: "#f0fdf4",
    action: "more",
  },
  {
    id: "tencent-meeting",
    name: "腾讯会议专家",
    description: "通过腾讯会议 CLI（tmeet）完成会议管理、录制搜索、纪要待办读取、参会报告及会中控制等",
    icon: "/assets/expert-icon-tencent-meeting.svg",
    iconBg: "#fef0f0",
    action: "add",
  },
];
