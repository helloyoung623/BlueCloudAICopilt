import type { HistoryItem } from "./chat/types";
import { sendOperation } from "./chat/send-operation.ts";
import type { ProjectItem } from "./projects/types";
import type { AutomationTask, AutomationIcon, ScheduleState } from "./components/automation/types";
import { SIDEBAR_DEMO_PROJECTS, SIDEBAR_DEMO_TASKS } from "./sidebar/demo-seed.ts";
import { ensureDemoAutomationSources } from "./automation/demo-source.ts";
import { DEMO_WORKBENCH_TASKS } from "./workbench/demo-workbench-data.ts";

// ─────────────────────────────────────────────────────────────────────────────
// 演示模式数据隔离的中央层。
//
// 职责只有一件事：把「当前是否演示模式」和「数据该落在哪个 localStorage 命名空间」
// 提供给不挂 React 的模块（agent 流、外部 store、Artifact store），并集中放好
// 演示模式要注入的示例种子。UI 层的 React 开关仍只有 demo-mode.tsx 那一套，
// 这里不新增第二套开关。
//
// 规则：
// ・真实数据键保持不变（向后兼容，不迁移、不重命名用户已有数据）；
// ・演示数据键统一加 `bluecloud.demo.` 前缀，刷新后和真实数据天然隔离；
// ・历史来源无法判断的一律不动（由 App 侧在必要处向用户确认）。
// ─────────────────────────────────────────────────────────────────────────────

export const DEMO_STORAGE_PREFIX = "bluecloud.demo.";

// ─────────────────────────────────────────────────────────────────────────────
// 演示模式不落盘。
//
// 演示数据是给观众看的 mock：操作当下要在页面上生效，但刷新 / 重新进入演示
// 模式后必须回到最初的 mock 样貌。因此凡是带 DEMO_STORAGE_PREFIX 前缀的键，
// 读写都落在这份模块级内存表里，绝不碰 localStorage：
// ・页面内：各 store 的 React state / 模块 state 照常更新，操作立即生效；
// ・刷新页面：JS 上下文重建，内存表清空 → loadJSON 读不到 → 重新注入种子；
// ・重新进入演示模式：setGlobalDemoMode 进入演示时清空内存表 → 同样回到种子。
// 真实模式的键不带前缀，仍走 localStorage，行为完全不变。
// ─────────────────────────────────────────────────────────────────────────────
const demoMemory = new Map<string, string>();

function isDemoKey(key: string): boolean {
  return key.startsWith(DEMO_STORAGE_PREFIX);
}

function clearDemoMemory(): void {
  demoMemory.clear();
}

// ─────────────────────────────────────────────────────────────────────────────
// 旧版演示缓存一次性清理。
//
// 本方案上线前，演示模式会把用户操作后的结果落盘到 `bluecloud.demo.*` 键里。
// 升级后这些旧数据会留在访问者浏览器里，并被新逻辑当成「种子基线」读出来，
// 导致刷新还是旧数据、回不到初始 mock。这里用新的迁移标记 `wb:demo-storage-epoch`
// 做一次性迁移：没有标记说明是旧版遗留（或首次访问新版），清空所有演示前缀键，
// 由各 store 重新注入种子；标记写下后，新版写入的初始基线不再被清理。
// 真实模式键不带前缀，不受影响。
// ─────────────────────────────────────────────────────────────────────────────
const DEMO_STORAGE_EPOCH_KEY = "wb:demo-storage-epoch";
const DEMO_STORAGE_EPOCH = "memory-v1";

/** 清理旧版遗留的演示缓存（真实模式键保留），只执行一次。 */
export function resetStaleDemoCache(): void {
  try {
    if (typeof window === "undefined") return;
    if (window.localStorage.getItem(DEMO_STORAGE_EPOCH_KEY) === DEMO_STORAGE_EPOCH) return;
    const staleKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(DEMO_STORAGE_PREFIX)) staleKeys.push(key);
    }
    staleKeys.forEach(key => window.localStorage.removeItem(key));
    window.localStorage.setItem(DEMO_STORAGE_EPOCH_KEY, DEMO_STORAGE_EPOCH);
  } catch {
    // 隐私模式 / localStorage 不可用：清不了旧数据也继续跑，演示模式本就不依赖落盘。
  }
  clearDemoMemory();
}

// 必须早于任何 store 读取演示键：本模块是所有 store 的共同依赖，加载时先完成清理。
resetStaleDemoCache();

// 全局模式快照：由 DemoModeProvider 写入，供非 React 代码同步读取。
// 模块加载时就按 localStorage 初始化，保证外部 store / Artifact store 在 React
// 渲染前就能读到正确模式；之后仍由 DemoModeProvider 在切换时同步写回。
// 语义与 demo-mode.tsx 的 readDemoMode 一致：无记录 / 记录 on / 非法值都算开启，
// 只有明确的 "off" 才关闭。
function readStoredDemoMode(): boolean {
  try {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem("wb:demo-mode") !== "off";
  } catch {
    return true;
  }
}

let currentMode = readStoredDemoMode();
const listeners = new Set<() => void>();

export function getDemoMode(): boolean {
  return currentMode;
}

export function setGlobalDemoMode(enabled: boolean): void {
  if (currentMode === enabled) return;
  currentMode = enabled;
  // 重新进入演示模式：丢弃上一轮演示会话在内存里的操作结果，让各 store 的
  // subscribeDemoMode 监听器重读时拿到空数据并重新注入种子（回到初始 mock）。
  // 退出演示模式时不清：真实模式本就不读演示命名空间，清不清互不影响。
  if (enabled) clearDemoMemory();
  listeners.forEach(listener => listener());
}

/** 非 React 模块订阅模式变化（例如外部 store 切换后重载当前模式的数据）。 */
export function subscribeDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 按「显式模式」给键加前缀，供切换过程中在还没改全局标志前读写目标模式。 */
export function scopedKeyFor(demo: boolean, base: string): string {
  return demo ? `${DEMO_STORAGE_PREFIX}${base}` : base;
}

/** 按当前全局模式给键加前缀。 */
export function scopedKey(base: string): string {
  return scopedKeyFor(getDemoMode(), base);
}

export function loadJSON<T>(key: string): T | null {
  try {
    let raw: string | null;
    if (isDemoKey(key)) {
      // 演示键：优先读内存表（本会话的用户操作）；内存未命中时回退读一次 localStorage
      // 里的「初始种子基线」。基线只在种子注入时写一次，用户操作从不覆盖它，所以刷新后
      // 内存清空、回退读到的仍是初始 mock，满足「刷新回到最初 mock」。
      raw = demoMemory.get(key) ?? null;
      if (raw === null) {
        const disk = window.localStorage.getItem(key);
        if (disk !== null) {
          raw = disk;
          demoMemory.set(key, disk);
        }
      }
    } else {
      raw = window.localStorage.getItem(key);
    }
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// 真实模式读取失败时，空列表只是页面兜底，不能让自动保存用它覆盖原始数据。
// 保护持续到重新加载页面，避免重试时把未合并的本地历史整批替换掉。
const unreadableLists = new Set<string>();

export function isListUnreadable(key: string): boolean {
  return unreadableLists.has(key);
}

export function loadStoredList<T>(key: string): T[] | null {
  if (isDemoKey(key)) return loadJSON<T[]>(key);
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const list: unknown = JSON.parse(raw);
    if (Array.isArray(list)) return list;
  } catch {
    // 存储不可访问和 JSON 损坏都需要保护原值。
  }
  unreadableLists.add(key);
  return null;
}

/** 写入 JSON；返回是否真的写成功（配额满 / 隐私模式返回 false，由调用方决定是否提示）。 */
export function saveJSON(key: string, value: unknown): boolean {
  if (isListUnreadable(key)) return false;
  try {
    const raw = JSON.stringify(value);
    if (isDemoKey(key)) {
      // 演示模式：只写内存，不落盘。序列化成功即视为成功。
      demoMemory.set(key, raw);
    } else {
      window.localStorage.setItem(key, raw);
    }
    return true;
  } catch {
    // 隐私模式 / 配额满：不打断主流程，但要让调用方知道没写进去。
    return false;
  }
}

export function removeJSON(key: string): void {
  try {
    if (isDemoKey(key)) demoMemory.delete(key);
    else window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * 种子基线写入：仅用于「初始 mock 种子」的注入。演示模式下除了写内存，
 * 还把这份固定基线写进 localStorage，作为刷新后回退读的初始快照。
 * 用户操作一律走 saveJSON（只写内存），绝不覆盖这份基线，所以刷新必然回到初始 mock。
 * 真实模式等价于 saveJSON。
 */
export function saveDemoSeed<T>(key: string, value: T): boolean {
  try {
    const raw = JSON.stringify(value);
    // 先写 localStorage 基线（可能抛），成功后再写内存，避免失败时留下半截状态。
    window.localStorage.setItem(key, raw);
    demoMemory.set(key, raw);
    return true;
  } catch {
    return false;
  }
}

// 兼容 artifact.ts 的 StorageLike：忽略传入键，统一读写当前模式对应的键。
export type ModeStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** 把「固定 base 键」包装成按当前模式自动分区的 storage，交给 LocalArtifactStore。 */
export function modeScopedStorage(base: string): ModeStorageLike {
  return {
    getItem: () => loadRaw(scopedKey(base)),
    setItem: (_key, value) => saveRaw(scopedKey(base), value),
    removeItem: () => removeRaw(scopedKey(base)),
  };
}

function loadRaw(key: string): string | null {
  try {
    if (isDemoKey(key)) {
      const memory = demoMemory.get(key) ?? null;
      if (memory !== null) return memory;
      // 与 loadJSON 一致：内存未命中时回退读一次 localStorage 初始种子基线并缓存。
      const disk = window.localStorage.getItem(key);
      if (disk !== null) demoMemory.set(key, disk);
      return disk;
    }
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveRaw(key: string, value: string): void {
  try {
    if (isDemoKey(key)) demoMemory.set(key, value);
    else window.localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

/**
 * 种子基线 raw 写入：演示模式下同时写内存和 localStorage 基线（用户操作不用它）。
 * 写入失败时必须把异常抛给调用方（例如 saveSourceLinks 要据此回滚任务），
 * 所以先写 localStorage（可能抛）再写内存，失败时不留半截状态。
 */
function saveDemoSeedRaw(key: string, value: string): void {
  window.localStorage.setItem(key, value);
  demoMemory.set(key, value);
}

function removeRaw(key: string): void {
  try {
    if (isDemoKey(key)) demoMemory.delete(key);
    else window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * 尊重键前缀分流的 StorageLike：带演示前缀的键走内存，其余走 localStorage。
 * 供自己拼键、绕过 scopedKey 的模块使用（资料库来源关联、演示工作台种子标记），
 * 保证它们和 loadJSON/saveJSON 一样遵守「演示模式不落盘」。
 */
export const modeStorage: ModeStorageLike = {
  getItem: key => loadRaw(key),
  setItem: (key, value) => saveRaw(key, value),
  removeItem: key => removeRaw(key),
};

/** 种子基线专用 storage：setItem 会把演示键写进 localStorage 基线，供刷新回退读。 */
export const modeSeedStorage: ModeStorageLike = {
  getItem: key => loadRaw(key),
  setItem: (key, value) => saveDemoSeedRaw(key, value),
  removeItem: key => removeRaw(key),
};

// ─────────────────────────────────────────────────────────────────────────────
// 各域示例种子（演示模式首次进入时注入；之后一律以用户操作后的持久化结果为准）。
// ─────────────────────────────────────────────────────────────────────────────

export const DEMO_PROJECTS: ProjectItem[] = SIDEBAR_DEMO_PROJECTS;

export const DEMO_CONNECTOR_STATE = {
  connectedIds: ["feishu", "m365", "dingtalk"],
  enabledIds: ["feishu", "m365"],
  // 演示模式 mock 一个连接异常（飞书）：下拉显示警示图标 + 提示，管理页显示「连接异常」标签。
  errorIds: ["feishu"],
} as const;

function demoSchedule(partial: Partial<ScheduleState>): ScheduleState {
  const base = {
    cycle: "每天" as ScheduleState["cycle"],
    weekdays: ["周一"],
    monthDays: ["1号"],
    yearMonth: 12,
    yearDay: "1号",
    time: "09:00",
    customInterval: 1,
    customUnit: "天" as ScheduleState["customUnit"],
    customMonthDays: ["1号"],
  };
  return { ...base, ...partial };
}

function demoAutomation(
  id: string,
  title: string,
  goal: string,
  status: AutomationTask["status"],
  icon: AutomationIcon,
  schedule: ScheduleState,
  records: AutomationTask["records"],
  extra: Partial<AutomationTask> = {},
): AutomationTask {
  const { cycle, weekdays, monthDays, time } = schedule;
  const description = status === "已启用"
    ? `${cycle} ${time}执行`
    : status === "已暂停"
      ? `${cycle} ${time}执行（已暂停）`
      : "已结束执行";
  return {
    id,
    title,
    cycle: `${cycle} · ${time}`,
    description,
    status,
    schedule,
    prompt: goal,
    icon,
    records,
    ...extra,
  };
}

// 原始任务种子：运行记录先不写落点，落点由 demo-source 根据同一份任务数据生成的
// 创建会话回填，保证「创建记录 / 运行记录 / 图钉落点」三者永远一一对应。
// 记录正文按「这次执行真正发出去的消息」写（就是任务指令本身），
// 不写「按任务要求执行：…」这类结果摘要——会话里的气泡也是这句。
const RAW_DEMO_AUTOMATION_TASKS: AutomationTask[] = [
  demoAutomation(
    "demo-automation-1",
    "每日早报",
    "每天早上汇总行业新闻与竞品动态，发一份简报到会话。",
    "已启用",
    "newspaper",
    demoSchedule({ cycle: "每天", weekdays: ["周一", "周二", "周三", "周四", "周五"], time: "08:30" }),
    [
      // 一份记录覆盖成功 / 未执行 / 失败三种状态：08:30 首跑成功 → 08:31 抓竞品超时失败
      // → 08:32 重试排队期间该时段未触发 → 08:33 重试成功。列表最新在上。
      // text 是这次执行「AI 产出的结果」的预览（真身是会话里那条结果消息，种子生成时会再对齐一次），
      // 不是任务指令 —— 指令在详情里已经有了。
      { id: "demo-run-7", time: "08:33", status: "成功", text: "每日早报：行业新闻 2 条（企业知识库检索前置，长文档问答压到 3 秒内）；竞品 B 发布新版客户端、竞品 C 开放结果推送接口。", duration: "2m48s" },
      { id: "demo-run-6", time: "08:32", status: "未执行", text: "本轮未触发：上一轮失败的重试仍在排队，按规则跳过，不计入扣费。" },
      { id: "demo-run-2", time: "08:31", status: "失败", text: "每日早报（本轮未完成）：抓取竞品官网更新时接口连续返回 504（网关超时），自动重试 1 次仍未成功，本轮没有生成简报。", duration: "1m05s" },
      { id: "demo-run-1", time: "08:30", status: "成功", text: "每日早报：行业新闻 2 条（AI 办公进入「自动交付」阶段），竞品 A 上线自动周报模板、竞品 B 新增智能体入口。", duration: "3m12s" },
    ],
  ),
  demoAutomation(
    "demo-automation-2",
    "每周经营复盘",
    "每周五下午汇总本周经营数据并输出复盘报告。",
    "已启用",
    "chart-bar",
    demoSchedule({ cycle: "每周", weekdays: ["周五"], time: "17:00" }),
    [
      // 两次执行取数时间不同，数据也不同：17:00 是盘中快照，23:09 是晚间回流后的复算。
      { id: "demo-run-3", time: "23:09", status: "成功", text: "本周经营复盘：数据截至 23:00，周活跃用户 1.27 万（环比 +9.1%），交付准时率 89%（环比 -5pct），主因周二、周三压测抢占测试环境。", duration: "4m59s" },
      { id: "demo-run-5", time: "17:00", status: "成功", text: "本周经营复盘：关键数据，周活跃用户 1.24 万（环比 +6.8%），新增付费 86 单（+12%），交付准时率 92%。", duration: "5m01s" },
    ],
  ),
  demoAutomation(
    "demo-automation-3",
    "竞品监控",
    "每周一监测竞品官网更新并整理成清单。",
    "已暂停",
    "radar",
    demoSchedule({ cycle: "每周", weekdays: ["周一"], time: "10:00" }),
    [
      { id: "demo-run-4", time: "10:00", status: "未执行", text: "任务已暂停，尚未执行。" },
    ],
  ),
  // 勾了「每次执行都新建任务」的示例：每次执行都开一条新任务（会话），挂在「客户调研」项目下。
  // 记录同时作为「任务触发过 → 执行方式只读」的样本：详情栏里那个复选框是勾上且点不动的。
  demoAutomation(
    "demo-automation-4",
    "每日客服反馈汇总",
    "每天早上汇总昨日客服反馈的要点，整理成一份反馈日报。",
    "已启用",
    "mail",
    demoSchedule({ cycle: "每天", weekdays: ["周一", "周二", "周三", "周四", "周五"], time: "09:30" }),
    [
      { id: "demo-run-8", time: "09:31", status: "成功", text: "客服反馈日报：昨日共 30 条反馈，其中功能咨询 12 条、体验问题 11 条、计费疑问 7 条；批量导出失败已定位为文件体积超限。", duration: "1m58s" },
      { id: "demo-run-9", time: "09:30", status: "成功", text: "客服反馈日报：昨日共 26 条反馈，其中功能咨询 11 条、体验问题 9 条、计费疑问 6 条；体验问题集中在批量导出偶发失败。", duration: "2m36s" },
    ],
    // 执行方式：每次执行都新建任务；新任务挂在「客户调研」项目下
    { newSessionEachRun: true, projectId: SIDEBAR_DEMO_PROJECTS[2].id },
  ),
  // 「已结束」的示例：仅一次的任务跑完那一轮就结束（App 层「仅一次」执行后会把状态置为已结束），
  // 之后不再触发。列表与详情里只看「已结束」，不再给暂停 / 更多这类操作。
  demoAutomation(
    "demo-automation-5",
    "月度经营简报",
    "汇总 11 月各区域销售数据，生成一份月度经营简报。",
    "已结束",
    "file-text",
    demoSchedule({ cycle: "仅一次", yearMonth: 12, yearDay: "10号", time: "10:00" }),
    [
      { id: "demo-run-10", time: "10:00", status: "成功", text: "11 月经营简报：全渠道销售额 ¥1,286 万（环比 +4.2%），华东 ¥468 万、华南 ¥392 万达成目标，华北完成率 82%。", duration: "3m05s" },
    ],
  ),
  // 另一种「已结束」：排期是每周循环，但高级设置里把「结束时间」设成了指定时间，
  // 到点后任务自动结束。把结束时间改掉（或改排期）保存后，会重新切回「已启用」。
  demoAutomation(
    "demo-automation-6",
    "销售线索周报",
    "每周一汇总上周各渠道销售线索与转化情况，整理成周报发到会话。",
    "已结束",
    "chart-bar",
    demoSchedule({ cycle: "每周", weekdays: ["周一"], time: "09:00" }),
    [
      { id: "demo-run-11", time: "09:00", status: "成功", text: "销售线索周报：上周新增线索 128 条（自然搜索 52、内容合作 41、活动报名 35），有效线索占比 63%，较前一周提升 4pct。", duration: "2m41s" },
    ],
    {
      endConfig: { mode: "指定时间", date: { year: 2026, month: 12, day: 8 }, time: "09:00", repeatTimes: 10 },
    },
  ),
  // 「重复 N 次后结束」的示例：已按设置跑过 2 次，详情高级设置里回显 2/10；
  // 次数下限为 3（运行次数 + 1），减号不能再往下调，手动输入更小的值会回到 3。
  demoAutomation(
    "demo-automation-7",
    "客服知识库巡检",
    "每天巡检客服知识库链接与更新状态，输出异常清单。",
    "已启用",
    "database",
    demoSchedule({ cycle: "每天", time: "09:00" }),
    [
      { id: "demo-run-12", time: "09:02", status: "成功", text: "客服知识库巡检：检查 128 条链接，2 条跳转异常、1 条内容超过 90 天未更新，清单已发到会话。", duration: "1m12s" },
      { id: "demo-run-13", time: "09:01", status: "失败", text: "客服知识库巡检：知识库接口超时，本轮未生成清单。", duration: "38s" },
    ],
    {
      endConfig: { mode: "重复", date: { year: 2027, month: 1, day: 15 }, time: "09:00", repeatTimes: 10 },
      repeatRunBase: 0,
    },
  ),
];

// 演示种子一次性算好：会话里带「创建记录 + 运行记录」，任务记录带对应落点。
// 生成的创建会话并入 DEMO_TASKS，任务本身带上 sourceConversationId 与记录落点。
const demoAutomationSeed = ensureDemoAutomationSources(SIDEBAR_DEMO_TASKS, RAW_DEMO_AUTOMATION_TASKS);

export const DEMO_AUTOMATION_TASKS: AutomationTask[] = demoAutomationSeed.tasks;
// 演示任务：侧栏示例 + 自动化创建会话 + 两个 mock 工作台的生成任务（A 挂在导航上、B 留在任务列表）。
export function createDemoApprovalTask(id: number): HistoryItem {
  const targetName = "旧版销售报表.xlsx";
  const approvalId = `demo-deletion-${id}`;
  return {
    id,
    title: "删除审批演示",
    messages: [
      { role: "user", text: `帮我删除${targetName}`, instant: true },
      {
        role: "process", text: "", instant: true, waitingApproval: true, summary: "好的，我会先去找这个文件。",
        localDeletionProcess: { id: approvalId, stage: "waiting" },
      },
      {
        role: "ai", text: "", instant: true,
        approval: { threadId: "", approvalId, label: "删除权限", summary: `删除「${targetName}」`, targetName, demo: true, status: "pending" },
      },
    ],
  };
}

const DEMO_INTENT_EXAMPLES = [
    {
      title: "意图确认演示（单个问题）",
      id: "demo-intent-single",
      questions: [{ id: "0", title: "活动的主要用途是什么？", type: "single" as const, options: ["路演", "汇报", "培训", "会议"], allowOther: true }],
    },
    {
      title: "意图确认演示（多个问题）",
      id: "demo-intent-multiple",
      questions: [
        { id: "0", title: "活动的主要用途是什么？", type: "single" as const, options: ["路演", "汇报", "培训"], allowOther: true },
        { id: "1", title: "活动面向哪些受众？", type: "multiple" as const, options: ["客户", "合作伙伴", "内部同事"], allowOther: true },
        { id: "2", title: "还有什么需要补充的吗？", type: "text" as const, options: [], allowOther: false },
      ],
    },
  ];

function demoIntentPair(example: typeof DEMO_INTENT_EXAMPLES[number], id: number, owner: string | null): HistoryItem["messages"] {
  const { operationId } = sendOperation();
  const contextScope = { owner, demo: true, projectId: null, conversationId: id };
  return [
    { role: "user", text: "帮我策划一次活动。", instant: true, contextScope, operationId },
    { role: "ai", text: "好的，我先确认几个细节。", instant: true, contextScope, replyToOperationId: operationId,
      intentConfirmation: { id: example.id, demo: true, questions: example.questions.map(question => ({ ...question, options: [...question.options] })), answers: {}, current: 0, status: "pending" } },
  ];
}

export function createDemoIntentTasks(firstId: number, owner: string | null = null): HistoryItem[] {
  return DEMO_INTENT_EXAMPLES.map((example, index) => ({
    id: firstId + index,
    title: example.title,
    messages: demoIntentPair(example, firstId + index, owner),
  }));
}

// 仅对已登记的内置演示种子恢复其固定原话和卡片来源；不推断任何一般旧回答。
// 项目移动、修改正文、已有来源标识、材料或删除残留等都不得重新获得来源。
export function restoreLegacyDemoIntentSeed(item: HistoryItem, owner: string | null): HistoryItem {
  if (item.projectId != null || !Number.isSafeInteger(item.id) || item.messages.length !== 2) return item;
  const [prompt, answer] = item.messages;
  const example = DEMO_INTENT_EXAMPLES.find(e => e.title === item.title && e.id === answer.intentConfirmation?.id);
  if (!example || prompt.role !== "user" || prompt.text !== "帮我策划一次活动。" || prompt.instant !== true
    || answer.role !== "ai" || answer.text !== "好的，我先确认几个细节。" || answer.instant !== true
    || Object.keys(prompt).some(key => !["role", "text", "instant", "at"].includes(key))
    || Object.keys(answer).some(key => !["role", "text", "instant", "at", "intentConfirmation"].includes(key))
    || JSON.stringify(answer.intentConfirmation) !== JSON.stringify({
      id: example.id, demo: true, questions: example.questions, answers: {}, current: 0, status: "pending",
    })) return item;
  const [canonicalPrompt, canonicalAnswer] = demoIntentPair(example, item.id, owner);
  return { ...item, messages: [
    { ...canonicalPrompt, ...(prompt.at === undefined ? {} : { at: prompt.at }) },
    { ...canonicalAnswer, ...(answer.at === undefined ? {} : { at: answer.at }) },
  ] };
}

export const DEMO_TASKS: HistoryItem[] = [...demoAutomationSeed.conversations, ...DEMO_WORKBENCH_TASKS];

// 演示种子的数据版本。种子只在首次进入演示模式时注入，之后以落盘数据为准，
// 所以演示数据改版（运行记录补齐成功/失败/未执行三态、正文换成真实结果、
// 加图钉落点、给复盘结果挂文件卡片产物、复盘两次执行数据区分、
// 记录按自己的落点对齐轮次、新增「每次执行都新建任务」的示例任务、
// 「运行于」绑到具体任务、执行结果不写「补发 / 补入」这类口吻、
// 新增「已结束」的示例任务、新增「重复 N 次后结束且已运行 2 次」的示例任务）后，
// 早先打开过的浏览器会一直停在旧样子。
// 版本号不一致时，App 侧用 resetDemoAutomationSources 把「预置演示任务」整体重建一次；
// 用户自建的任务、自建的会话一律不碰。修改演示种子后记得 +1。
export const DEMO_SEED_VERSION = 10;
