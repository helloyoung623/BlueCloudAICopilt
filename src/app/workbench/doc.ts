import type { WorkbenchBlock, WorkbenchDoc, WorkbenchMetric, WorkbenchModule } from "../chat/types";

/**
 * 从 SSE 事件里读工作台结构。
 *
 * SSE 是外部输入，缺字段 / 类型不对时宁可放弃，也不让面板拿半截数据渲染出空白卡片。
 * 所以这里按字段白名单逐个校验：服务端新加的字段（比如模块的展示形态 blocks）必须
 * 在这里登记，否则会被静默丢掉——之前 blocks 就是这样白做了一轮。
 */

const MAX_MODULES = 8;
const MAX_BLOCKS = 2;

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const strList = (value: unknown, limit: number): string[] =>
  (Array.isArray(value) ? value : [])
    .map(item => str(item))
    .filter(Boolean)
    .slice(0, limit);

function readMetrics(value: unknown): WorkbenchMetric[] {
  return (Array.isArray(value) ? value : [])
    .map(raw => {
      if (!raw || typeof raw !== "object") return null;
      const metric = raw as Record<string, unknown>;
      const label = str(metric.label);
      if (!label) return null;
      const metricValue = str(metric.value);
      const note = str(metric.note);
      return { label, ...(metricValue ? { value: metricValue } : {}), ...(note ? { note } : {}) };
    })
    .filter((metric): metric is WorkbenchMetric => metric !== null);
}

function readBlock(value: unknown): WorkbenchBlock | null {
  if (!value || typeof value !== "object") return null;
  const block = value as Record<string, unknown>;
  switch (str(block.type)) {
    case "table": {
      const columns = strList(block.columns, 5);
      const rows = (Array.isArray(block.rows) ? block.rows : [])
        .map(row => strList(row, columns.length))
        .filter(row => row.some(Boolean))
        .slice(0, 6);
      if (columns.length < 2 || !rows.length) return null;
      // 单元格数量对不齐时按表头补齐，表格不会错列
      return { type: "table", columns, rows: rows.map(row => columns.map((_, index) => row[index] ?? "")) };
    }
    case "list": {
      const entries = (Array.isArray(block.entries) ? block.entries : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const entry = raw as Record<string, unknown>;
          const title = str(entry.title);
          if (!title) return null;
          const meta = str(entry.meta);
          const status = str(entry.status);
          return {
            title,
            ...(meta ? { meta } : {}),
            ...(status === "ok" || status === "warn" || status === "risk" || status === "todo" ? { status } : {}),
          };
        })
        .filter((entry): entry is { title: string; meta?: string; status?: "ok" | "warn" | "risk" | "todo" } => entry !== null)
        .slice(0, 6);
      return entries.length ? { type: "list", entries } : null;
    }
    case "progress": {
      const bars = (Array.isArray(block.bars) ? block.bars : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const bar = raw as Record<string, unknown>;
          const label = str(bar.label);
          const value = Number(bar.value);
          if (!label || !Number.isFinite(value)) return null;
          return { label, value: Math.max(0, Math.min(100, Math.round(value))) };
        })
        .filter((bar): bar is { label: string; value: number } => bar !== null)
        .slice(0, 5);
      return bars.length ? { type: "progress", bars } : null;
    }
    case "timeline": {
      const events = (Array.isArray(block.events) ? block.events : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const event = raw as Record<string, unknown>;
          const title = str(event.title);
          if (!title) return null;
          const time = str(event.time);
          const detail = str(event.detail);
          return { time, title, ...(detail ? { detail } : {}) };
        })
        .filter((event): event is { time: string; title: string; detail?: string } => event !== null)
        .slice(0, 6);
      return events.length ? { type: "timeline", events } : null;
    }
    case "fields": {
      const items = strList(block.items, 8);
      return items.length ? { type: "fields", items } : null;
    }
    default:
      return null;
  }
}

export function readWorkbenchDoc(value: unknown): WorkbenchDoc | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = str(record.name);
  const purpose = str(record.purpose);
  const modules = (Array.isArray(record.modules) ? record.modules : [])
    .map(raw => {
      if (!raw || typeof raw !== "object") return null;
      const entry = raw as Record<string, unknown>;
      const title = str(entry.title);
      const items = strList(entry.items, 12);
      const metrics = readMetrics(entry.metrics);
      const blocks = (Array.isArray(entry.blocks) ? entry.blocks : [])
        .map(readBlock)
        .filter((block): block is WorkbenchBlock => block !== null)
        .slice(0, MAX_BLOCKS);
      // 有字段、有真实指标、或有模型挑好的展示形态，都算能画；三者都没有就别占一张卡
      if (!title || (!items.length && !metrics.length && !blocks.length)) return null;
      const source = str(entry.source);
      return {
        title,
        items,
        ...(metrics.length ? { metrics } : {}),
        ...(blocks.length ? { blocks } : {}),
        ...(source ? { source } : {}),
      };
    })
    .filter((module): module is WorkbenchModule => module !== null)
    .slice(0, MAX_MODULES);
  if (!name || !modules.length) return null;
  return { name, purpose, modules };
}
