import type { HistoryItem, Message } from "../chat/types";
import type { ProjectItem } from "../projects/types";
import { demoMessageAt } from "../chat/demo-message-times.ts";

/**
 * 本地预览用的侧栏示例数据（?demo=sidebar）。
 * 一份数据同时铺满「置顶 / 项目 / 任务 / 历史对话」四组，打开即可试拖拽，
 * 不用再手动建项目和发消息。不带参数时完全不注入，正常路径与测试不受影响。
 */
export function wantsSidebarDemo(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "sidebar";
}

const DEMO_IDS = {
  projects: [9001, 9002, 9003],
  tasks: [9101, 9102, 9103, 9104, 9105, 9106],
};

/** 示例 id 高大段，避免和运行时新建任务的自增 id 冲突。 */
export function sidebarDemoNextId(): number {
  return Math.max(...DEMO_IDS.tasks, ...DEMO_IDS.projects) + 1;
}

function messages(text: string): Message[] {
  return [
    { role: "user", text, at: demoMessageAt(0) },
    { role: "ai", text: `已收到：${text}`, instant: true },
  ];
}

function task(id: number, title: string, extra: Partial<HistoryItem> = {}): HistoryItem {
  return { id, title, messages: messages(title), createdAt: 1765000000000 + id, ...extra };
}

export const SIDEBAR_DEMO_PROJECTS: ProjectItem[] = [
  {
    id: DEMO_IDS.projects[0],
    name: "品牌升级专项",
    description: "视觉规范与对外物料",
    instruction: "围绕品牌升级整理视觉规范与对外物料。",
    pinned: true,
    owner: "我",
  },
  {
    id: DEMO_IDS.projects[1],
    name: "季度经营复盘",
    description: "经营数据与复盘报告",
    instruction: "汇总季度经营数据，输出复盘报告。",
    owner: "我",
  },
  {
    id: DEMO_IDS.projects[2],
    name: "客户调研",
    description: "访谈与需求整理",
    instruction: "整理客户访谈记录并提炼需求。",
    owner: "我",
  },
];

export const SIDEBAR_DEMO_TASKS: HistoryItem[] = [
  // 置顶任务（置顶区里已有项目，这一行会带聊天气泡图标）
  task(DEMO_IDS.tasks[0], "置顶：下周例会纪要", { pinned: true }),
  // 置顶项目下的任务：留一条在展开列表，便于体验拖进/拖出项目
  task(DEMO_IDS.tasks[1], "品牌视觉稿整理", { projectId: DEMO_IDS.projects[0] }),
  task(DEMO_IDS.tasks[2], "对外物料文案", { projectId: DEMO_IDS.projects[0] }),
  // 普通项目下的任务
  task(DEMO_IDS.tasks[3], "经营数据汇总", { projectId: DEMO_IDS.projects[1] }),
  task(DEMO_IDS.tasks[4], "复盘报告初稿", { projectId: DEMO_IDS.projects[1] }),
  // 普通任务区
  task(DEMO_IDS.tasks[5], "独立任务：竞品分析"),
];
