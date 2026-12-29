import { useSyncExternalStore } from "react";
import type { PageSpec } from "./spec";
import { getDemoMode, loadJSON, saveJSON, scopedKey, subscribeDemoMode } from "../mode-data.ts";
import { cloudConversationAccount } from "../chat/cloud-conversations.ts";
import { loadAccountNavigation, queueAccountNavigation, refreshAccountNavigation, type NavigationState } from "./cloud-navigation.ts";
import { DEMO_DEFAULT_NAV_WORKBENCH, DEMO_WORKBENCHES } from "./demo-workbench-data.ts";

/**
 * 侧栏「更多」导航面板里的工作台入口，与工作台面板「更多 → 添加到导航」共享同一份状态。
 *
 * 参考 connectors-store 的 useSyncExternalStore 模式：任一处增删/改名，另一处立刻反映。
 * 只在内存里（和连接器一致），刷新即回到空；工作台 Artifact 本身仍走 localStorage。
 */

export type NavWorkbench = {
  /** Artifact id，或 spec 路径下由页面结构算出的稳定 key（spec:xxxx）。 */
  id: string;
  name: string;
  /** /assets/workbench-icon-*.svg 里的一个，编辑信息弹窗可改。 */
  icon: string;
  /**
   * spec 路径（模型直接给页面结构）不会落成 Artifact，没有 id 可以重新打开；
   * 这份入口自带结构快照，点导航项时原样再喂一次渲染器。
   */
  spec?: PageSpec;
};

/** 自定义工作台导航项在 order 里的 id 前缀，避免和 projects/automation 这类内置项撞名。 */
export const NAV_WORKBENCH_PREFIX = "wb:";
/** 侧栏「新任务」以下最多显示几个导航项（Figma 10427:65864「显示（3/5）」）。 */
export const NAV_MAX_DISPLAYED = 5;
/** 内置导航项：顺序即默认顺序，都不可删除（只能折叠进「更多」）。 */
export const NAV_BUILTIN_IDS = ["projects", "automation", "library", "meeting", "extensions"] as const;
/** 默认显示 3 个（项目 / 自动化任务 / 资料库），会议助手与「技能·专家·连接器」默认折叠进「更多」。 */
const NAV_DEFAULT_DISPLAYED = 3;

/**
 * 「自定义导航」编辑器的状态：order 是全部导航项的完整顺序，
 * 前 displayed 个显示在侧栏，其余折叠进「更多」。
 */
export type NavLayout = { order: string[]; displayed: number };

const EMPTY: NavWorkbench[] = [];

/** 快照本身就是数组，订阅方拿到的是稳定引用，可以直接 some / map / length。 */
let items: NavWorkbench[] = EMPTY;
let layout: NavLayout = { order: [...NAV_BUILTIN_IDS], displayed: NAV_DEFAULT_DISPLAYED };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function getSnapshot() { return items; }
function getLayoutSnapshot() { return layout; }

export function useNavWorkbenches(): NavWorkbench[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 「自定义导航」编辑器是否打开。
 * 入口有两个：侧栏「更多 → 自定义导航」，以及工作台面板「添加到导航」后的 toast 按钮，
 * 所以开关放在 store 里（只存在内存），由侧栏统一渲染那一个弹窗。
 */
let navEditorOpen = false;
const editorListeners = new Set<() => void>();
const emitEditor = () => editorListeners.forEach(listener => listener());
function subscribeEditor(listener: () => void) {
  editorListeners.add(listener);
  return () => { editorListeners.delete(listener); };
}
function getEditorSnapshot() { return navEditorOpen; }

export function useNavEditorOpen(): boolean {
  return useSyncExternalStore(subscribeEditor, getEditorSnapshot, getEditorSnapshot);
}

export function setNavEditorOpen(next: boolean) {
  if (navEditorOpen === next) return;
  navEditorOpen = next;
  emitEditor();
}

/**
 * 侧栏「更多」是否因「添加到导航」动效结束而被自动选中，以及刚挂进「更多」的工作台 id。
 * 动效结束后只高亮「更多」这一行、不自动展开浮层；等用户 hover / 点开「更多」时，
 * 再把新挂进来的那条工作台高亮成选中态。点击别处或失去焦点时由侧栏清掉。
 */
let moreNavSelectedId: string | null = null;
const selectedListeners = new Set<() => void>();
const emitSelected = () => selectedListeners.forEach(listener => listener());
function subscribeSelected(listener: () => void) {
  selectedListeners.add(listener);
  return () => { selectedListeners.delete(listener); };
}
function getSelectedSnapshot() { return moreNavSelectedId; }

export function useMoreNavSelected(): boolean {
  return useSyncExternalStore(subscribeSelected, getSelectedSnapshot, getSelectedSnapshot) !== null;
}

export function useMoreNavSelectedId(): string | null {
  return useSyncExternalStore(subscribeSelected, getSelectedSnapshot, getSelectedSnapshot);
}

export function setMoreNavSelected(next: string | null | false) {
  const id = typeof next === "string" ? next : null;
  if (moreNavSelectedId === id) return;
  moreNavSelectedId = id;
  emitSelected();
}

/**
 * 「添加到导航」飞行 + 扫光动效是否正在进行。
 * 动效期间哪怕新工作台正好是当前打开的工作台，也不能提前显示「更多」/该行的选中灰底，
 * 否则扫光还没播完选中态就跳出来了；等扫光结束再一起放开。
 */
let navFlyActive = false;
const flyListeners = new Set<() => void>();
const emitFly = () => flyListeners.forEach(listener => listener());
function subscribeFly(listener: () => void) {
  flyListeners.add(listener);
  return () => { flyListeners.delete(listener); };
}
function getFlySnapshot() { return navFlyActive; }

export function useNavFlyActive(): boolean {
  return useSyncExternalStore(subscribeFly, getFlySnapshot, getFlySnapshot);
}

export function setNavFlyActive(next: boolean) {
  if (navFlyActive === next) return;
  navFlyActive = next;
  emitFly();
}

/** 侧栏顺序 / 显示数量；编辑器拖动时写入这里，侧栏立刻跟着变。 */
export function useNavLayout(): NavLayout {
  return useSyncExternalStore(subscribe, getLayoutSnapshot, getLayoutSnapshot);
}

/** 丢掉已经不存在的导航项、补齐缺失的内置项、夹紧显示数量。 */
function normalizeLayout(next: NavLayout): NavLayout {
  const known = new Set<string>(NAV_BUILTIN_IDS);
  items.forEach(item => known.add(`${NAV_WORKBENCH_PREFIX}${item.id}`));
  const order: string[] = [];
  const seen = new Set<string>();
  next.order.forEach(id => {
    if (!known.has(id) || seen.has(id)) return;
    seen.add(id);
    order.push(id);
  });
  NAV_BUILTIN_IDS.forEach(id => {
    if (seen.has(id)) return;
    seen.add(id);
    order.push(id);
  });
  // 允许 0：用户可以把所有项都收进「更多」，编辑器会显示「展示（0/5）」+ 虚线落区
  const displayed = Math.min(Math.max(0, Math.round(next.displayed)), NAV_MAX_DISPLAYED, order.length);
  return { order, displayed };
}

export function applyNavLayout(next: NavLayout) {
  const normalized = normalizeLayout(next);
  const same = normalized.displayed === layout.displayed && normalized.order.length === layout.order.length
    && normalized.order.every((id, index) => id === layout.order[index]);
  if (same) return;
  layout = normalized;
  persist();
  emit();
}

/**
 * 落点所在的分区。「显示 / 收起」两段是同一份顺序的前后两截，
 * 光看落点下标分不出来：把最后一项拖到下面那条分界线上时，插入下标正好还是它自己，
 * 顺序没变但归属要从「显示」变成「收起」——所以必须额外带上目标分区。
 */
export type NavDropSection = "auto" | "shown" | "collapsed";

/**
 * 把第 from 项拖到 to 位。跨越「显示 / 收起」分界时同步增减显示数量，
 * 这样从「收起」拖进上面就是「加进侧栏」，拖下去就是「收起」；上限 5 个。
 *
 * section：落点在哪个分区。`shown` 表示落在显示区（该项要显示出来），
 * `collapsed` 表示落在收起区（该项要收起来），`auto` 按原来的下标跨过分界来推断。
 */
export function moveInLayout(
  current: NavLayout,
  from: number,
  to: number,
  section: NavDropSection = "auto",
): NavLayout {
  const order = [...current.order];
  if (from < 0 || from >= order.length || to < 0 || to >= order.length) return current;
  // 显式分区时即使下标没变也要继续：归属变了（例如第一项被拖进收起区）
  if (from === to && section === "auto") return current;
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  let displayed = current.displayed;
  if (section === "collapsed") {
    // 从展示区收起来一项，展示区就少一项（不会把下面原本收起的项顶上来）；
    // 本来就是收起区里的项，展示数量不变
    const rest = displayed - (from < displayed ? 1 : 0);
    displayed = Math.min(rest, to);
  } else if (section === "shown") {
    // 连它一起显示（同时把中间原本收起的项一并展开），上限 5 个
    displayed = Math.max(displayed, Math.min(to + 1, NAV_MAX_DISPLAYED));
  } else if (from < current.displayed && to >= current.displayed) {
    displayed = Math.max(0, displayed - 1);
  } else if (from >= current.displayed && to < current.displayed) {
    displayed = Math.min(NAV_MAX_DISPLAYED, displayed + 1);
  }
  return { order, displayed };
}

export function moveNavItem(from: number, to: number) {
  applyNavLayout(moveInLayout(layout, from, to));
}

/**
 * spec 路径下没有 Artifact id，但导航项需要一个稳定标识：
 * 用 purpose + intent + 根节点 + 节点 id 列表做一次短哈希，同一份结构永远得到同一个 key，
 * 面板关掉再打开也不会在导航里堆出重复项。
 * **刻意不含 title**：「编辑信息」改标题后面板 spec 的 title 会变，若 title 参与 key，
 * 面板与消息卡片（spec 还是旧标题）就会算出不同的 key，之后改的图标 / 名字再也同步不到卡片。
 */
export function specWorkbenchKey(spec: PageSpec): string {
  const source = [spec.purpose ?? "", spec.intent ?? "", spec.root, ...spec.nodes.map(node => node.id)].join("|");
  let hash = 5381;
  for (let i = 0; i < source.length; i += 1) hash = ((hash << 5) + hash + source.charCodeAt(i)) | 0;
  return `spec:${(hash >>> 0).toString(36)}`;
}

export function getNavWorkbench(id: string): NavWorkbench | undefined {
  return items.find(entry => entry.id === id);
}

export function addNavWorkbench(item: NavWorkbench) {
  if (items.some(entry => entry.id === item.id)) return;
  items = [...items, item];
  setNavWorkbenchIcon(item.id, item.icon);
  // 新加进来的排在最后 → 落进「更多」，和设计稿的默认状态一致；用户可在编辑器里拖上去
  layout = normalizeLayout({ order: [...layout.order, `${NAV_WORKBENCH_PREFIX}${item.id}`], displayed: layout.displayed });
  persist();
  emit();
}

export function removeNavWorkbench(id: string) {
  if (!items.some(entry => entry.id === id)) return;
  items = items.filter(entry => entry.id !== id);
  layout = normalizeLayout({ order: layout.order, displayed: layout.displayed });
  if (moreNavSelectedId === id) setMoreNavSelected(null);
  persist();
  emit();
}

export function hasNavWorkbench(id: string) {
  return items.some(entry => entry.id === id);
}

/**
 * 工作台图标（「编辑信息」里选的那个）。
 *
 * 单独存一份、不依赖导航项：工作台可能还没加进导航，这时 nav store 里根本没有它的记录，
 * 但消息里的工作台卡片也要显示同一个图标。加进 / 移出导航都不影响这张表。
 */
let icons: Record<string, string> = {};
const iconListeners = new Set<() => void>();
const emitIcons = () => iconListeners.forEach(listener => listener());
function subscribeIcons(listener: () => void) {
  iconListeners.add(listener);
  return () => { iconListeners.delete(listener); };
}
function getIconsSnapshot() { return icons; }

/**
 * 首次进入（当前模式没有任何持久化导航数据）时的默认导航：
 * ・演示模式：内置项之外默认带一个 mock 工作台（工作台 A），展示 4 项、其余内置项收进「更多」；
 * ・真实模式：保持内置五项、默认展示前 3 项。
 */
function defaultNavState(): { items: NavWorkbench[]; layout: NavLayout; icons: Record<string, string> } {
  if (getDemoMode()) {
    const navId = `${NAV_WORKBENCH_PREFIX}${DEMO_DEFAULT_NAV_WORKBENCH.id}`;
    return {
      items: [{
        id: DEMO_DEFAULT_NAV_WORKBENCH.id,
        name: DEMO_DEFAULT_NAV_WORKBENCH.title,
        icon: DEMO_DEFAULT_NAV_WORKBENCH.icon,
      }],
      layout: { order: ["projects", "automation", "library", navId, "meeting", "extensions"], displayed: 4 },
      icons: Object.fromEntries(DEMO_WORKBENCHES.map(item => [item.id, item.icon])),
    };
  }
  return {
    items: EMPTY,
    layout: { order: [...NAV_BUILTIN_IDS], displayed: NAV_DEFAULT_DISPLAYED },
    icons: {},
  };
}

/** 某个工作台当前用的图标 id（app / book / …）；没设置过返回 undefined，调用方决定兜底。 */
export function useNavWorkbenchIcon(id: string | null | undefined): string | undefined {
  const map = useSyncExternalStore(subscribeIcons, getIconsSnapshot, getIconsSnapshot);
  return id ? map[id] : undefined;
}

/** 全部工作台的图标表（资料库等工作台列表需要批量取图标）。 */
export function useNavWorkbenchIcons(): Record<string, string> {
  return useSyncExternalStore(subscribeIcons, getIconsSnapshot, getIconsSnapshot);
}

export function getNavWorkbenchIcon(id: string): string | undefined {
  return icons[id];
}

/** 工作台名称上限（「编辑信息」输入框的 10 字限制）。 */
export const WORKBENCH_NAME_MAX_LENGTH = 10;

/** 把工作台名字压到上限内（按字符而非 UTF-16 码元计数，避免切坏 emoji）。 */
export function clampWorkbenchName(value: string) {
  const chars = Array.from(value);
  return chars.length > WORKBENCH_NAME_MAX_LENGTH ? chars.slice(0, WORKBENCH_NAME_MAX_LENGTH).join("") : value;
}

/** 「编辑信息」提交图标：卡片与侧栏导航项一起变。 */
export function setNavWorkbenchIcon(id: string, icon: string) {
  const itemChanged = items.some(entry => entry.id === id && entry.icon !== icon);
  if (icons[id] === icon && !itemChanged) return;
  if (icons[id] !== icon) {
    icons = { ...icons, [id]: icon };
    emitIcons();
  }
  if (itemChanged) {
    items = items.map(entry => entry.id === id ? { ...entry, icon } : entry);
    emit();
  }
  persist();
}

/** 编辑信息后同步导航面板里的名字和图标。 */
export function updateNavWorkbench(id: string, patch: { name?: string; icon?: string }) {
  if (patch.icon) setNavWorkbenchIcon(id, patch.icon);
  if (!items.some(entry => entry.id === id)) return;
  items = items.map(entry => entry.id === id ? { ...entry, ...patch } : entry);
  persist();
  emit();
}

/** 改名后 spec 里的标题也要跟着走，否则从侧栏重新打开又回到旧名字。 */
export function renameNavWorkbenchSpec(id: string, title: string) {
  const entry = items.find(item => item.id === id);
  if (!entry?.spec) return;
  items = items.map(item => item.id === id && item.spec ? { ...item, spec: { ...item.spec, title } } : item);
  persist();
  emit();
}

// ── 演示 / 真实模式分区持久化 ──────────────────────────────────────────────
// 自定义导航项（顺序 / 显示数量 / 图标）按模式各自保存：演示模式里的「添加到导航」
// 不会出现在真实模式，刷新后两套仍隔离。编辑弹窗开关是纯 UI 状态，不落盘。
const NAV_STORAGE_KEY = "bluecloud.nav-workbenches";

type NavPersisted = { items: NavWorkbench[]; layout: NavLayout; icons: Record<string, string> };

function persist() {
  const state={ items, layout, icons } satisfies NavPersisted;
  if (!getDemoMode() && cloudConversationAccount()) { queueAccountNavigation(state); return; }
  saveJSON(scopedKey(NAV_STORAGE_KEY), state);
}

export function loadCloudNavigation() {
  const owner=cloudConversationAccount();
  if(!owner||getDemoMode())return Promise.resolve();
  const legacy=loadJSON<NavPersisted>(NAV_STORAGE_KEY);
  return loadAccountNavigation(legacy && Array.isArray(legacy.items) && Array.isArray(legacy.layout?.order) && legacy.icons ? legacy : null, (state:NavigationState|null)=>{
    if(getDemoMode()||cloudConversationAccount()!==owner)return;
    const next=state??defaultNavState();
    items=next.items;layout=normalizeLayout(next.layout);icons=next.icons;
    emitIcons();emit();
  });
}

function hydrate() {
  const persisted = !getDemoMode() && cloudConversationAccount() ? null : loadJSON<Partial<NavPersisted>>(scopedKey(NAV_STORAGE_KEY));
  if (persisted && Array.isArray(persisted.items) && Array.isArray(persisted.layout?.order)) {
    items = persisted.items;
    layout = normalizeLayout(persisted.layout as NavLayout);
    icons = persisted.icons && typeof persisted.icons === "object" ? persisted.icons : {};
  } else {
    const fallback = defaultNavState();
    items = fallback.items;
    layout = fallback.layout;
    icons = fallback.icons;
  }
  navEditorOpen = false;
  emitEditor();
  emitIcons();
  emit();
}

// 模块加载时先按当前模式读取；切换模式时重新读取并同步到侧栏。
hydrate();
subscribeDemoMode(hydrate);
if(typeof window!=="undefined")window.addEventListener("focus",()=>void refreshAccountNavigation());
