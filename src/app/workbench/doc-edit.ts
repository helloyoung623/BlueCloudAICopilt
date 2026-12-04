/**
 * 工作台结构编辑的纯逻辑（P2-0）：克隆 / 归一化 / 脏检查。
 *
 * 编辑的是一份草稿 doc，保存时才归一化成 A2UI 操作追加新版本。这里刻意和
 * doc.ts（读外部输入）用同一套上限与判定：编辑后的结构再被读回来时形状不变，
 * 「保存 → 刷新 → 重开」才不会因为归一化差异又变成未保存状态。
 *
 * 零框架依赖，Node 单测直接跑。
 */
import type { WorkbenchBlock, WorkbenchDoc, WorkbenchMetric, WorkbenchModule } from "../chat/types";

const MAX_MODULES = 8;
const MAX_BLOCKS = 2;
const MAX_ITEMS = 12;
const MAX_METRICS = 8;
const MAX_TABLE_COLUMNS = 5;
const MAX_TABLE_ROWS = 6;
const MAX_LIST_ENTRIES = 6;
const MAX_BARS = 5;
const MAX_EVENTS = 6;
const MAX_FIELDS = 8;

const trim = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const textList = (values: string[], limit: number): string[] =>
  values.map(trim).filter(Boolean).slice(0, limit);

export function cloneDoc(doc: WorkbenchDoc): WorkbenchDoc {
  return JSON.parse(JSON.stringify(doc)) as WorkbenchDoc;
}

/** 两份结构是否一致：编辑态用它判断「有未保存的修改」。 */
export function sameDoc(a: WorkbenchDoc | null, b: WorkbenchDoc | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizeBlock(block: WorkbenchBlock): WorkbenchBlock | null {
  switch (block.type) {
    case "table": {
      // 表头空着也补个占位名：清空表头不应该让整张表连数据一起消失
      const columns = block.columns
        .slice(0, MAX_TABLE_COLUMNS)
        .map((column, index) => trim(column) || `列${index + 1}`);
      if (columns.length < 2) return null;
      const rows = block.rows
        .map(row => columns.map((_, index) => trim(row[index])))
        .filter(row => row.some(Boolean))
        .slice(0, MAX_TABLE_ROWS);
      if (!rows.length) return null;
      return { type: "table", columns, rows };
    }
    case "list": {
      const entries = block.entries
        .map(entry => {
          const title = trim(entry.title);
          if (!title) return null;
          const meta = trim(entry.meta);
          return { title, ...(meta ? { meta } : {}), ...(entry.status ? { status: entry.status } : {}) };
        })
        .filter((entry): entry is { title: string; meta?: string; status?: "ok" | "warn" | "risk" | "todo" } => entry !== null)
        .slice(0, MAX_LIST_ENTRIES);
      return entries.length ? { type: "list", entries } : null;
    }
    case "progress": {
      const bars = block.bars
        .map(bar => {
          const label = trim(bar.label);
          if (!label) return null;
          const value = Number(bar.value);
          if (!Number.isFinite(value)) return null;
          return { label, value: Math.max(0, Math.min(100, Math.round(value))) };
        })
        .filter((bar): bar is { label: string; value: number } => bar !== null)
        .slice(0, MAX_BARS);
      return bars.length ? { type: "progress", bars } : null;
    }
    case "timeline": {
      const events = block.events
        .map(event => {
          const title = trim(event.title);
          if (!title) return null;
          const time = trim(event.time);
          const detail = trim(event.detail);
          return { time, title, ...(detail ? { detail } : {}) };
        })
        .filter((event): event is { time: string; title: string; detail?: string } => event !== null)
        .slice(0, MAX_EVENTS);
      return events.length ? { type: "timeline", events } : null;
    }
    case "fields": {
      const items = textList(block.items, MAX_FIELDS);
      return items.length ? { type: "fields", items } : null;
    }
    default:
      return null;
  }
}

function normalizeModule(module: WorkbenchModule): WorkbenchModule | null {
  // 标题被清空时补一个占位名：只因为少了个名字就把整张卡连同数据删掉太粗暴
  const title = trim(module.title) || "未命名模块";
  const items = textList(module.items ?? [], MAX_ITEMS);
  const metrics: WorkbenchMetric[] = (module.metrics ?? [])
    .map(metric => {
      const label = trim(metric.label);
      if (!label) return null;
      const value = trim(metric.value);
      const note = trim(metric.note);
      return { label, ...(value ? { value } : {}), ...(note ? { note } : {}) };
    })
    .filter((metric): metric is WorkbenchMetric => metric !== null)
    .slice(0, MAX_METRICS);
  const blocks = (module.blocks ?? [])
    .map(normalizeBlock)
    .filter((block): block is WorkbenchBlock => block !== null)
    .slice(0, MAX_BLOCKS);
  // 和 readWorkbenchDoc 一致：字段 / 指标 / 展示块全空才算空模块（标题不算内容）
  if (!items.length && !metrics.length && !blocks.length) return null;
  const source = trim(module.source);
  return {
    title,
    items,
    ...(metrics.length ? { metrics } : {}),
    ...(blocks.length ? { blocks } : {}),
    ...(source ? { source } : {}),
  };
}

/**
 * 保存前归一化：去首尾空白、丢空行/空指标、套用渲染侧的上限。
 * 不改变用户看得见的结构，只清掉输入过程中留下的空壳。
 */
export function normalizeDoc(doc: WorkbenchDoc): WorkbenchDoc {
  const modules = doc.modules
    .map(normalizeModule)
    .filter((module): module is WorkbenchModule => module !== null)
    .slice(0, MAX_MODULES);
  const name = trim(doc.name) || "工作台";
  const purpose = trim(doc.purpose);
  return { name, ...(purpose ? { purpose } : {}), modules };
}
