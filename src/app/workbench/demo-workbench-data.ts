/**
 * 演示模式的两个 mock 工作台及其「生成任务」数据。
 *
 * ・工作台 A（artifact-demo-preview）：默认已经添加到侧栏导航，生成它的任务挂在导航项上，
 *   不出现在侧栏任务列表；
 * ・工作台 B（artifact-demo-preview-2）：普通任务，任务列表里能看到，
 *   它的第一条内容就是生成这个工作台的一轮对话（用户提问 → AI 执行过程 → AI 回复带工作台卡片）。
 *
 * 这里只放纯数据（不依赖 React / localStorage），供 mode-data、navigation-store、
 * demo-seed、App 与单测共用，避免循环依赖。
 */
import type { HistoryItem, Message, ProcessPreset, WorkbenchDoc } from "../chat/types";
import { demoMessageAt } from "../chat/demo-message-times.ts";

/** 工作台 A 的 Artifact id（沿用旧种子 id，老演示数据不需要迁移）。 */
export const DEMO_WORKBENCH_A_ID = "artifact-demo-preview";
/** 工作台 B 的 Artifact id。 */
export const DEMO_WORKBENCH_B_ID = "artifact-demo-preview-2";

/** 生成工作台的任务 id（高段位，避开侧栏 9101+、自动化 9201+ 与资料库来源任务）。 */
export const DEMO_WORKBENCH_TASK_A_ID = 9301;
export const DEMO_WORKBENCH_TASK_B_ID = 9302;

/** 演示工作台种子版本：改了两个 mock 工作台内容 / 任务后 +1（2：工作台 A 改名为 8 字、补上执行过程）。 */
export const DEMO_WORKBENCH_SEED_VERSION = 2;

/** 工作台 A：华东大区经营复盘（8 字，在工作台 10 字上限内）。 */
export const DEMO_DOC: WorkbenchDoc = {
  name: "华东大区经营复盘",
  purpose: "汇总本季度业绩、关键动作与风险，供周会使用。",
  modules: [
    {
      title: "核心指标",
      items: [],
      source: "CRM 同步",
      metrics: [
        { label: "季度营收", value: "¥ 8,240 万", note: "同比 +18.4%" },
        { label: "目标完成率", value: "94%", note: "差 520 万" },
        { label: "新增客户", value: "126", note: "环比 +12" },
        { label: "毛利率", value: "38.6%", note: "同比 -1.2pt" },
      ],
      blocks: [{ type: "fields", items: ["统计口径：确认收入", "更新时间：12 月 3 日"] }],
    },
    {
      title: "区域业绩",
      items: [],
      blocks: [
        {
          type: "table",
          columns: ["区域", "营收", "完成率", "同比"],
          rows: [
            ["上海", "3,120 万", "102%", "+21%"],
            ["江苏", "2,480 万", "96%", "+15%"],
            ["浙江", "1,860 万", "88%", "+9%"],
            ["安徽", "780 万", "79%", "+4%"],
          ],
        },
      ],
    },
    {
      title: "本季度关键动作",
      items: [],
      blocks: [
        {
          type: "list",
          entries: [
            { title: "上海金融行业专项", meta: "签约 6 家 · 1,120 万", status: "ok" },
            { title: "江苏渠道伙伴扩编", meta: "新增 12 家 · 覆盖 4 个地级市", status: "ok" },
            { title: "浙江中小企业套餐", meta: "转化率 11%，低于 15% 目标", status: "warn" },
            { title: "安徽新区域团队", meta: "10 月完成组建，仍在爬坡", status: "todo" },
          ],
        },
      ],
    },
    {
      title: "目标完成度",
      items: [],
      blocks: [
        {
          type: "progress",
          bars: [
            { label: "营收目标", value: 94 },
            { label: "新增客户", value: 105 },
            { label: "续约率", value: 87 },
            { label: "回款", value: 72 },
          ],
        },
      ],
    },
    {
      title: "关键节点",
      items: [],
      blocks: [
        {
          type: "timeline",
          events: [
            { time: "10-08", title: "Q4 目标下达", detail: "华东大区 8,760 万" },
            { time: "11-02", title: "上海金融专项启动", detail: "首批 3 家客户入场" },
            { time: "11-24", title: "江苏渠道完成签约", detail: "12 家伙伴完成培训" },
            { time: "12-03", title: "月度复盘", detail: "确认 12 月冲刺方案" },
          ],
        },
      ],
    },
    {
      title: "风险与下一步",
      items: [],
      blocks: [
        {
          type: "list",
          entries: [
            { title: "回款滞后 2,100 万", meta: "集中在 3 家制造业客户", status: "risk" },
            { title: "浙江套餐定价偏高", meta: "建议 12 月试点折扣", status: "warn" },
            { title: "12 月冲刺计划", meta: "重点攻 8 家存量大客户", status: "todo" },
          ],
        },
      ],
    },
  ],
};

/** 工作台 B：项目交付看板。 */
export const DEMO_DOC_B: WorkbenchDoc = {
  name: "项目交付看板",
  purpose: "盯住在建项目的进度、风险与本周待办，交付节点一眼看清。",
  modules: [
    {
      title: "交付概览",
      items: [],
      source: "项目资料",
      metrics: [
        { label: "在建项目", value: "18", note: "本周新增 2 个" },
        { label: "按期交付率", value: "89%", note: "环比 +3pt" },
        { label: "延期项目", value: "2", note: "均为接口联调阻塞" },
      ],
    },
    {
      title: "重点项目进度",
      items: [],
      blocks: [
        {
          type: "table",
          columns: ["项目", "阶段", "进度", "负责人"],
          rows: [
            ["数据中台迁移", "联调", "75%", "陈磊"],
            ["智慧园区升级", "开发", "52%", "李敏"],
            ["客服知识库", "验收", "95%", "王浩"],
          ],
        },
      ],
    },
    {
      title: "风险与阻塞",
      items: [],
      blocks: [
        {
          type: "list",
          entries: [
            { title: "数据中台接口联调延期 3 天", meta: "第三方供应商排期冲突", status: "risk" },
            { title: "智慧园区硬件到货偏晚", meta: "预计影响 1 周开发联调", status: "warn" },
            { title: "客服知识库等待验收确认", meta: "本周五前完成签收", status: "todo" },
          ],
        },
      ],
    },
    {
      title: "本周待办",
      items: ["确认数据中台联调计划", "跟进园区硬件到货", "输出客服知识库验收报告"],
    },
  ],
};

export type DemoWorkbenchSpec = {
  id: string;
  title: string;
  /** 工作台图标 id（见 workbench-info-dialog 的 WORKBENCH_ICONS）。 */
  icon: string;
  doc: WorkbenchDoc;
  taskId: number;
  /** 生成它的任务名（侧栏与资料库「来源」列显示任务名）。 */
  taskTitle: string;
  /** 生成这一轮里的用户提问。 */
  prompt: string;
  /** 这一轮的执行过程（演示模式下模拟 agent 的行动说明 + 步骤，和真实 agent 同构）。 */
  process: ProcessPreset;
};

export const DEMO_WORKBENCHES: DemoWorkbenchSpec[] = [
  {
    id: DEMO_WORKBENCH_A_ID,
    title: DEMO_DOC.name,
    icon: "app",
    doc: DEMO_DOC,
    taskId: DEMO_WORKBENCH_TASK_A_ID,
    taskTitle: "经营复盘工作台搭建",
    prompt: "帮我搭建一个「华东大区经营复盘」工作台",
    process: {
      running: "正在搭建「华东大区经营复盘」工作台",
      summary: "已解析经营复盘诉求并生成工作台页面",
      title: "工作台搭建过程",
      actions: [
        { label: "解析经营复盘诉求与工作台模块", icon: "analyze" },
        { label: "读取华东大区 Q4 营收与目标数据", icon: "read" },
        { label: "汇总区域业绩、关键动作与风险项", icon: "extract" },
        { label: "生成「华东大区经营复盘」工作台页面", icon: "generate" },
        { label: "校验指标口径与模块排版", icon: "check" },
      ],
    },
  },
  {
    id: DEMO_WORKBENCH_B_ID,
    title: DEMO_DOC_B.name,
    icon: "book",
    doc: DEMO_DOC_B,
    taskId: DEMO_WORKBENCH_TASK_B_ID,
    taskTitle: "项目交付看板搭建",
    prompt: "帮我搭建一个「项目交付看板」工作台",
    process: {
      running: "正在搭建「项目交付看板」工作台",
      summary: "已梳理项目进度并生成工作台页面",
      title: "工作台搭建过程",
      actions: [
        { label: "解析看板目标与关注的项目指标", icon: "analyze" },
        { label: "读取在建项目进度与风险数据", icon: "read" },
        { label: "整理重点项目进度与本周待办", icon: "extract" },
        { label: "生成「项目交付看板」工作台页面", icon: "generate" },
        { label: "校验进度数据与看板排版", icon: "check" },
      ],
    },
  },
];

/** 默认添加到导航的工作台（工作台 A）。 */
export const DEMO_DEFAULT_NAV_WORKBENCH = DEMO_WORKBENCHES[0];

/** 演示种子工作台的日期文案（消息卡片副标题用）。 */
const DEMO_WORKBENCH_DATE = "2026-12-18 09:19";

function buildWorkbenchTask(spec: DemoWorkbenchSpec): HistoryItem {
  const messages: Message[] = [
    {
      role: "user",
      text: spec.prompt,
      at: demoMessageAt(0),
      instant: true,
    },
    {
      role: "process",
      text: "",
      thinking: false,
      instant: true,
      preset: spec.process,
    },
    {
      role: "ai",
      text: `已按需求搭好「${spec.title}」工作台，可在右侧查看，后续想调整内容随时告诉我。`,
      instant: true,
      workbench: {
        name: spec.title,
        date: DEMO_WORKBENCH_DATE,
        artifactId: spec.id,
      },
    },
  ];
  return {
    id: spec.taskId,
    title: spec.taskTitle,
    messages,
    createdAt: 1765000000000 + spec.taskId,
  };
}

/** 两个 mock 工作台对应的任务（工作台 A 的任务在 A 进入导航时隐藏，B 的任务常驻列表）。 */
export const DEMO_WORKBENCH_TASKS: HistoryItem[] = DEMO_WORKBENCHES.map(buildWorkbenchTask);
