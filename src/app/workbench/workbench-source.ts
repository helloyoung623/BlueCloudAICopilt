/**
 * 工作台产物 ↔ 生成它的任务（会话）之间的关联。
 *
 * 用途：
 *  1. 资料库里的工作台记录：「来源」列显示生成它的任务名（任务在项目下显示「项目名/任务名」）；
 *  2. 侧栏任务列表：工作台被加入导航后，生成它的任务挂在导航项上、从任务列表移除；
 *     工作台取消导航后任务回到列表；
 *  3. 从导航点开工作台全屏后收起，左侧显示的就是生成它的任务；
 *  4. 资料库工作台行的「定位到消息位置」：跳到来源任务里生成它的那条消息。
 *
 * 键 = 工作台标识：doc 路径是 Artifact id；spec 路径是 specWorkbenchKey（新路径已落成 Artifact，仍兼容旧 key）。
 * 演示 / 真实模式按 scopedKey 分区，互不串数据。
 */
import { useSyncExternalStore } from "react";
import type { PageSpec } from "./spec";
import { loadJSON, saveJSON, scopedKey, subscribeDemoMode } from "../mode-data.ts";
import { specWorkbenchKey } from "./navigation-store.ts";

export type WorkbenchSourceLink = {
  /** 生成这个工作台的任务（会话）id。 */
  conversationId: number;
  /** 任务名快照：任务被删除后「来源」列仍有可显示的文本。 */
  taskTitle?: string;
};

export type WorkbenchSources = Record<string, WorkbenchSourceLink>;

const STORAGE_KEY = "bluecloud.workbench.sources.v1";

let sources: WorkbenchSources = {};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function isLink(value: unknown): value is WorkbenchSourceLink {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const link = value as Record<string, unknown>;
  return typeof link.conversationId === "number" && Number.isFinite(link.conversationId)
    && (link.taskTitle === undefined || typeof link.taskTitle === "string");
}

function hydrate() {
  const persisted = loadJSON<Record<string, unknown>>(scopedKey(STORAGE_KEY));
  const next: WorkbenchSources = {};
  if (persisted && typeof persisted === "object" && !Array.isArray(persisted)) {
    for (const [key, value] of Object.entries(persisted)) {
      if (isLink(value)) next[key] = value;
    }
  }
  sources = next;
  emit();
}

hydrate();
subscribeDemoMode(hydrate);

export function getWorkbenchSources(): WorkbenchSources {
  return sources;
}

export function useWorkbenchSources(): WorkbenchSources {
  return useSyncExternalStore(subscribe, () => sources, () => sources);
}

export function getWorkbenchSource(key: string | null | undefined): WorkbenchSourceLink | undefined {
  return key ? sources[key] : undefined;
}

export function setWorkbenchSource(key: string, link: WorkbenchSourceLink): void {
  if (!key || !isLink(link)) return;
  const current = sources[key];
  if (current && current.conversationId === link.conversationId && current.taskTitle === link.taskTitle) return;
  sources = { ...sources, [key]: link };
  saveJSON(scopedKey(STORAGE_KEY), sources);
  emit();
}

export function removeWorkbenchSource(key: string | null | undefined): void {
  if (!key || !(key in sources)) return;
  const next = { ...sources };
  delete next[key];
  sources = next;
  saveJSON(scopedKey(STORAGE_KEY), sources);
  emit();
}

/** 工作台卡片对应的稳定标识：优先 Artifact id，旧 spec-only 卡片用结构哈希。 */
export function workbenchKeyOfCard(
  workbench: { artifactId?: string; spec?: PageSpec } | null | undefined,
): string | null {
  if (!workbench) return null;
  if (workbench.artifactId) return workbench.artifactId;
  if (workbench.spec) return specWorkbenchKey(workbench.spec);
  return null;
}

type WorkbenchMessageCarrier = {
  workbench?: { artifactId?: string; spec?: PageSpec };
};

/** 在会话消息里找生成这个工作台的那条消息（按稳定标识扫描，不依赖消息下标）。 */
export function findWorkbenchMessageIndex(
  messages: ReadonlyArray<WorkbenchMessageCarrier>,
  key: string,
): number {
  return messages.findIndex(message => workbenchKeyOfCard(message.workbench) === key);
}

/**
 * 已经加入导航的工作台所对应的任务 id 集合：
 * 这些任务挂在导航项上，不应再出现在侧栏任务列表里。
 */
export function hiddenConversationIds(
  navWorkbenchIds: Iterable<string>,
  map: WorkbenchSources = sources,
): Set<number> {
  const keys = new Set(navWorkbenchIds);
  const hidden = new Set<number>();
  for (const [key, link] of Object.entries(map)) {
    if (keys.has(key)) hidden.add(link.conversationId);
  }
  return hidden;
}

/**
 * 资料库「来源」列文本。
 * 任务还在：任务在项目下 → `项目名/任务名`，否则就是任务名；
 * 任务已删除：退回关联里记录的任务名快照；连快照都没有时显示「—」。
 */
export function workbenchSourceLabel(input: {
  link?: WorkbenchSourceLink;
  conversation?: { title: string };
  projectName?: string;
}): string {
  if (input.conversation) {
    return input.projectName
      ? `${input.projectName}/${input.conversation.title}`
      : input.conversation.title;
  }
  const fallback = input.link?.taskTitle?.trim();
  return fallback || "—";
}
