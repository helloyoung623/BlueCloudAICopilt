import type { SidebarTask } from "../chat/conversation-state";
import type { ProjectItem } from "../projects/types";

// 侧栏「置顶」分组的数据投影。
// 最近更新：独立任务与项目混排，项目取其所有关联任务的最新活动时间。
// 置顶是「移入置顶区」：置顶项从下方原来的「任务 / 项目」分组里移出，只在这里出现。
export type PinnedEntry =
  | { kind: "task"; task: SidebarTask }
  | { kind: "project"; project: ProjectItem };

export function buildPinnedEntries(
  tasks: readonly SidebarTask[],
  projects: readonly ProjectItem[],
  allTasks: readonly SidebarTask[] = tasks,
): PinnedEntry[] {
  const pinnedTasks = tasks
    .filter(task => task.pinned && !task.archived)
    .sort((a, b) => (b.createdAt ?? b.id) - (a.createdAt ?? a.id))
    .map((task): PinnedEntry => ({ kind: "task", task }));
  const pinnedProjects = projects
    .filter(project => project.pinned && !project.archived)
    .sort((a, b) => b.id - a.id)
    .map((project): PinnedEntry => ({ kind: "project", project }));
  const activity = (task: SidebarTask) => Math.max(task.latestActivityAt ?? 0, Number.isFinite(task.createdAt) && (task.createdAt ?? 0) > 0 ? task.createdAt! : 0);
  const projectActivity = new Map<number, number>();
  for (const task of allTasks) {
    if (task.projectId !== undefined) projectActivity.set(task.projectId, Math.max(projectActivity.get(task.projectId) ?? 0, activity(task)));
  }
  const time = (entry: PinnedEntry) => entry.kind === "task" ? activity(entry.task) : (projectActivity.get(entry.project.id) ?? 0);
  // Stable sort preserves the previous order where timestamps tie or are genuinely unknown.
  return [...pinnedTasks, ...pinnedProjects].sort((a,b) => time(b) - time(a));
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

export type PinnedSortMode = "recent" | "manual";
export type PinnedSortPreference = { mode: PinnedSortMode; order: string[] };
export function normalizePinnedOrder(order: readonly string[], keys: readonly string[]): string[] {
  const known = new Set(keys), next = new Set<string>();
  for (const key of order) if (known.has(key)) next.add(key);
  for (const key of keys) next.add(key);
  return [...next];
}
export function applyPinnedOrder(entries: readonly PinnedEntry[], order: readonly string[]): PinnedEntry[] {
  const byKey = new Map(entries.map(entry => [pinnedEntryKey(entry), entry]));
  return normalizePinnedOrder(order, [...byKey.keys()]).map(key => byKey.get(key)!);
}
export function movePinnedKey(order: readonly string[], key: string, target: string | null, edge: "before" | "after"): string[] {
  if (target === key) return [...order];
  const next = order.filter(item => item !== key);
  const index = target === null ? next.length : next.indexOf(target);
  if (index < 0) return [...order];
  next.splice(index + (target !== null && edge === "after" ? 1 : 0), 0, key);
  return next;
}
