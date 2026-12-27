import { EMAIL_LOOKUP_SHORTCUT, EMAIL_LOOKUP_SHORTCUT_EN } from "../chat/shortcut-routing.ts";

export type SuggestMode = "default" | "ppt" | "workbench";
export type Suggestion = {
  id: string;
  topic: string;
  zh: string;
  en: string;
  demoOnly?: boolean;
};

// 每个主题代表一种独立任务意图。除演示邮件外，所有建议都能从空白输入开始。
function topic(name: string, ...items: [string, string, string, boolean?][]): Suggestion[] {
  return items.map(([id, zh, en, demoOnly]) => ({ id, topic: name, zh, en, demoOnly }));
}

export const catalog: Record<SuggestMode, Suggestion[][]> = {
  default: [
    topic("沟通",
      ["mail-demo", EMAIL_LOOKUP_SHORTCUT, EMAIL_LOOKUP_SHORTCUT_EN, true],
      ["delay", "写一封项目延期说明邮件", "Draft a project delay email"],
      ["invite", "写一份客户访谈邀请函", "Draft a client interview invite"]),
    topic("计划",
      ["launch", "列一份产品上线前检查清单", "Make a launch checklist"],
      ["onboard", "制定新员工首周入职计划", "Plan a new hire’s first week"],
      ["pilot", "拆解新产品试点的实施步骤", "Plan a product pilot"]),
    topic("决策",
      ["survey", "对比访谈和问卷的适用场景", "Compare interviews and surveys"],
      ["vendor", "设计供应商评估打分表", "Create a vendor scorecard"],
      ["buy", "分析自研和采购软件的利弊", "Compare building vs. buying apps"]),
    topic("调研",
      ["office", "调研 AI 办公助手的发展趋势", "Research AI office trends"],
      ["pricing", "对比主流协作工具的定价", "Compare team tool pricing"],
      ["service", "调研智能客服的应用案例", "Find AI support case studies"]),
    topic("文档",
      ["weekly", "设计一份团队周报模板", "Draft a weekly team report template"],
      ["retro", "拟一份项目复盘会议议程", "Plan a project review agenda"],
      ["brief", "写一份产品需求文档模板", "Draft a product brief template"]),
    topic("流程",
      ["review", "设计合同审批流程", "Map a contract approval flow"],
      ["handoff", "梳理跨团队交接流程", "Plan a team handoff process"],
      ["triage", "设计客户反馈分级处理流程", "Design a feedback triage flow"]),
  ],
  ppt: [
    topic("汇报",
      ["progress", "生成一份项目周报 PPT 模板", "Create a weekly update deck"],
      ["quarter", "做一份季度经营汇报 PPT 模板", "Create a quarterly review deck"],
      ["annual", "制作年度述职 PPT 模板", "Create an annual review deck"]),
    topic("产品",
      ["intro", "做一份智能办公产品介绍 PPT", "Create an AI office product deck"],
      ["release", "制作智能手表发布会 PPT", "Create a smartwatch launch deck"],
      ["walkthrough", "生成协作平台功能演示 PPT", "Create a team app demo deck"]),
    topic("培训",
      ["training", "制作一份新员工培训 PPT", "Create a new hire training deck"],
      ["writing", "做一份商务写作技巧 PPT", "Create a business writing deck"],
      ["meetings", "生成高效会议方法分享 PPT", "Make slides on effective meetings"]),
    topic("提案",
      ["partner", "制作渠道合作提案 PPT 模板", "Create a partnership pitch deck"],
      ["store", "生成咖啡店创业计划 PPT", "Create a café business pitch deck"],
      ["upgrade", "做一份客服系统升级方案 PPT", "Pitch a support upgrade in slides"]),
    topic("研究",
      ["market", "生成新能源车市场趋势 PPT", "Create an EV market trends deck"],
      ["users", "制作用户调研报告 PPT 模板", "Create a user research deck"],
      ["competitor", "生成在线教育竞品分析 PPT", "Compare learning apps in slides"]),
    topic("活动",
      ["event", "制作团队建设活动策划 PPT", "Create a team event deck"],
      ["show", "做一份展会复盘 PPT 模板", "Create a trade show recap deck"],
      ["salon", "生成读书分享会开场 PPT", "Create book club opening slides"]),
  ],
  workbench: [
    topic("项目",
      ["kanban", "搭建按负责人分组的任务看板模板", "Build a task dashboard by owner"],
      ["milestones", "构建展示延期里程碑的项目看板", "Build a milestone risk dashboard"],
      ["backlog", "创建展示需求优先级的工作台模板", "Build a backlog priority dashboard"]),
    topic("数据",
      ["sales", "创建月度销售趋势示例仪表盘", "Build a sample monthly sales dashboard"],
      ["traffic", "搭建展示渠道流量对比的数据看板", "Build a channel traffic dashboard"],
      ["funnel", "构建转化漏斗示例仪表盘", "Build a sample conversion dashboard"]),
    topic("客户",
      ["leads", "构建展示客户跟进进度的工作台", "Build a client follow-up dashboard"],
      ["tickets", "搭建客服工单状态看板模板", "Build a support ticket status dashboard"],
      ["deals", "创建展示商机阶段的销售看板模板", "Build a deal pipeline dashboard"]),
    topic("团队",
      ["shift", "创建展示班次安排的工作台模板", "Build a shift schedule dashboard"],
      ["capacity", "搭建展示成员工时的看板模板", "Build a team hours dashboard"],
      ["skills", "构建展示培训进度的团队看板", "Build a training progress dashboard"]),
    topic("运营",
      ["stock", "搭建低库存商品示例看板", "Build a sample low-stock dashboard"],
      ["budget", "创建展示预算使用与风险的工作台", "Build a budget risk dashboard"],
      ["orders", "构建展示到货状态的采购看板", "Build a delivery status dashboard"]),
    topic("个人",
      ["focus", "搭建待办与专注计划工作台模板", "Build a focus plan dashboard"],
      ["reading", "创建展示阅读进度的读书看板", "Build a reading progress dashboard"],
      ["habit", "构建展示习惯完成情况的工作台", "Build a habit progress dashboard"]),
  ],
};
