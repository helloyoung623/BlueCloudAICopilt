import type { SidebarTask } from "../chat/conversation-state";
import type { ProjectItem } from "../projects/types";

// 侧栏「置顶」分组的数据投影。
// 分组内顺序固定：任务在前、项目在后（Figma 101:1826）；同类型按最近创建排前面。
// 置顶是「移入置顶区」：置顶项从下方原来的「任务 / 项目」分组里移出，只在这里出现。
export type PinnedEntry =
  | { kind: "task"; task: SidebarTask }
  | { kind: "project"; project: ProjectItem };

export function buildPinnedEntries(
  tasks: readonly SidebarTask[],
  projects: readonly ProjectItem[],
): PinnedEntry[] {
  const pinnedTasks = tasks
    .filter(task => task.pinned && !task.archived)
    .sort((a, b) => (b.createdAt ?? b.id) - (a.createdAt ?? a.id))
    .map((task): PinnedEntry => ({ kind: "task", task }));
  const pinnedProjects = projects
    .filter(project => project.pinned && !project.archived)
    .sort((a, b) => b.id - a.id)
    .map((project): PinnedEntry => ({ kind: "project", project }));
  return [...pinnedTasks, ...pinnedProjects];
}

export function pinnedEntryKey(entry: PinnedEntry): string {
  return entry.kind === "task" ? `task:${entry.task.id}` : `project:${entry.project.id}`;
}

/**
 * 置顶分组里任务行的聊天气泡图标：
 * - 分组里全是任务时不显示（Figma 里这是红框标出的多余图标）；
 * - 分组里出现了项目，所有任务行都显示（不论是否来自项目），用来区分任务行和项目行。
 */
export function showPinnedTaskIcon(entry: PinnedEntry, hasPinnedProject: boolean): boolean {
  return entry.kind === "task" && hasPinnedProject;
}
