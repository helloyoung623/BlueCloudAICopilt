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
import type { PageSpec } from "./spec.ts";
import { demoMessageAt } from "../chat/demo-message-times.ts";
import { buildProjectBoardSpec, PROJECT_BOARD_PURPOSE, PROJECT_BOARD_TITLE } from "../../../server/project-board-spec.mjs";

/** 工作台 A 的 Artifact id（沿用旧种子 id，老演示数据不需要迁移）。 */
export const DEMO_WORKBENCH_A_ID = "artifact-demo-preview";
/** 工作台 B 的 Artifact id。 */
export const DEMO_WORKBENCH_B_ID = "artifact-demo-preview-2";

/** 生成工作台的任务 id（高段位，避开侧栏 9101+、自动化 9201+ 与资料库来源任务）。 */
export const DEMO_WORKBENCH_TASK_A_ID = 9301;
export const DEMO_WORKBENCH_TASK_B_ID = 9302;

/** 演示工作台种子版本：改了两个 mock 工作台内容 / 名称后 +1（4：A 换成 9 图项目看板）。 */
export const DEMO_WORKBENCH_SEED_VERSION = 4;

/** 工作台 A 的 9 图看板结构（与线上 /api/chat 的确定性「项目看板」样例同源）。 */
export const DEMO_PROJECT_BOARD_SPEC: PageSpec = buildProjectBoardSpec() as PageSpec;

/** 工作台 A 的兼容 doc 形状（仅旧路径与导出测试使用，页面内容以 DEMO_PROJECT_BOARD_SPEC 为准）。 */
export const DEMO_DOC: WorkbenchDoc = {
  name: PROJECT_BOARD_TITLE,
  purpose: PROJECT_BOARD_PURPOSE,
  modules: [],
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
  doc?: WorkbenchDoc;
  /** 页面结构工作台（PageSpec），优先于 doc。 */
  spec?: PageSpec;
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
    title: DEMO_PROJECT_BOARD_SPEC.title,
    icon: "app",
    doc: DEMO_DOC,
    spec: DEMO_PROJECT_BOARD_SPEC,
    taskId: DEMO_WORKBENCH_TASK_A_ID,
    taskTitle: "项目看板搭建",
    prompt: "帮我搭建一个「项目看板」，展示目标达成率、任务分布和近 20 周交付情况",
    process: {
      running: "正在搭建「项目看板」",
      summary: "已梳理目标达成率、任务分布与近 20 周交付情况并生成看板页面",
      title: "工作台搭建过程",
      actions: [
        { label: "解析项目看板诉求与图表模块", icon: "analyze" },
        { label: "读取目标达成率、任务分布与近 20 周交付数据", icon: "read" },
        { label: "汇总累计交付、风险趋势与团队效能", icon: "extract" },
        { label: "生成「项目看板」9 张图表", icon: "generate" },
        { label: "校验图表口径与三列布局排版", icon: "check" },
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
