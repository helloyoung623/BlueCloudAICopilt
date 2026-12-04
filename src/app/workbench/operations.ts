/**
 * WorkbenchDoc ⇄ A2UI 操作的纯逻辑，零框架依赖。
 *
 * 生成侧（doc → ops）以前在 catalog.tsx 里，但那个文件 import 了 CopilotKit，
 * 会被拖进主包。Artifact 是数据层，不能依赖渲染框架，所以把协议部分抽到这里；
 * catalog.tsx 再 re-export，保持原有调用方不变。
 */
import type { ArtifactOperation } from "./artifact";
import type { WorkbenchBlock, WorkbenchDoc, WorkbenchMetric, WorkbenchModule } from "../chat/types";

export const WORKBENCH_SURFACE_ID = "workbench";
export const WORKBENCH_CATALOG_ID = "bluecloud/workbench@1";
const MAX_MODULES = 8;

const BLOCK_COMPONENT: Record<WorkbenchBlock["type"], string> = {
  table: "TableBlock",
  list: "ListBlock",
  progress: "ProgressBlock",
  timeline: "TimelineBlock",
  fields: "FieldsBlock",
};
const COMPONENT_BLOCK: Record<string, WorkbenchBlock["type"]> = Object.fromEntries(
  Object.entries(BLOCK_COMPONENT).map(([type, component]) => [component, type]),
) as Record<string, WorkbenchBlock["type"]>;

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const strList = (value: unknown, limit: number): string[] =>
  (Array.isArray(value) ? value : []).map(item => str(item)).filter(Boolean).slice(0, limit);

/** 一个块 → A2UI 组件节点（props 名字和目录里的声明一致）。 */
function blockNode(id: string, block: WorkbenchBlock) {
  switch (block.type) {
    case "table":
      return { id, component: BLOCK_COMPONENT.table, columns: block.columns, rows: block.rows };
    case "list":
      return { id, component: BLOCK_COMPONENT.list, entries: block.entries };
    case "progress":
      return { id, component: BLOCK_COMPONENT.progress, bars: block.bars };
    case "timeline":
      return { id, component: BLOCK_COMPONENT.timeline, events: block.events };
    default:
      return { id, component: BLOCK_COMPONENT.fields, items: block.items };
  }
}

/** 结构 → A2UI 操作。整份页面用一个 createSurface 建出来，新结构到达时重建同名 surface。 */
export function workbenchOperations(doc: WorkbenchDoc): ArtifactOperation[] {
  const modules = doc.modules.slice(0, MAX_MODULES);
  const nodes: ArtifactOperation[] = [];
  for (const [index, module] of modules.entries()) {
    const blocks = module.blocks ?? [];
    const blockIds = blocks.map((_, blockIndex) => `m${index}b${blockIndex}`);
    blocks.forEach((block, blockIndex) => nodes.push(blockNode(blockIds[blockIndex], block)));
    nodes.push({
      id: `m${index}`,
      component: "ModuleCard",
      title: module.title,
      index,
      ...(module.items?.length ? { items: module.items } : {}),
      ...(module.metrics?.length
        ? {
            metrics: module.metrics.map(metric => ({
              label: metric.label,
              ...(metric.value ? { value: metric.value } : {}),
              ...(metric.note ? { note: metric.note } : {}),
            })),
          }
        : {}),
      ...(module.source ? { source: module.source } : {}),
      ...(blockIds.length ? { children: blockIds } : {}),
    });
  }
  return [
    {
      version: "1.0",
      createSurface: {
        surfaceId: WORKBENCH_SURFACE_ID,
        catalogId: WORKBENCH_CATALOG_ID,
        components: [
          {
            id: "root",
            component: "WorkbenchPage",
            ...(doc.purpose ? { purpose: doc.purpose } : {}),
            children: modules.map((_, index) => `m${index}`),
          },
          ...nodes,
        ],
      },
    },
  ];
}

/**
 * 渲染只吃「当前这一版」：从最后一条 createSurface 开始。
 *
 * Artifact 的 ops 是完整历史（每保存一次追加一条 createSurface），但 surface 管理器
 * 不接受对已存在 surface 再来一次 createSurface —— 整段历史喂进去，第二版会被静默拒绝，
 * 页面停在第一版。历史留在 Artifact 里做版本管理，渲染只取最后一版。
 */
export function renderOperations(ops: ArtifactOperation[]): ArtifactOperation[] {
  for (let index = ops.length - 1; index >= 0; index--) {
    const op = ops[index];
    if (op && typeof op === "object" && "createSurface" in op) return ops.slice(index);
  }
  return ops;
}

type Node = Record<string, unknown> & { id?: string; component?: string };

function readBlockNode(node: Node): WorkbenchBlock | null {
  const type = COMPONENT_BLOCK[str(node.component)];
  switch (type) {
    case "table": {
      const columns = strList(node.columns, 5);
      const rows = (Array.isArray(node.rows) ? node.rows : [])
        .map(row => strList(row, columns.length))
        .filter(row => row.some(Boolean))
        .slice(0, 6);
      if (columns.length < 2 || !rows.length) return null;
      return { type: "table", columns, rows: rows.map(row => columns.map((_, index) => row[index] ?? "")) };
    }
    case "list": {
      const entries = (Array.isArray(node.entries) ? node.entries : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const entry = raw as Node;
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
      const bars = (Array.isArray(node.bars) ? node.bars : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const bar = raw as Node;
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
      const events = (Array.isArray(node.events) ? node.events : [])
        .map(raw => {
          if (!raw || typeof raw !== "object") return null;
          const event = raw as Node;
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
      const items = strList(node.items, 8);
      return items.length ? { type: "fields", items } : null;
    }
    default:
      return null;
  }
}

/**
 * A2UI 操作 → WorkbenchDoc。
 *
 * 用途：① 从 Artifact 恢复结构给面板标题 / 脚注统计；② 旧消息（doc-only）与新消息
 * （artifactId）在 UI 上收敛成同一种形状。ops 是外部持久化数据，仍按字段白名单读。
 * title 由 Artifact 元数据提供（createSurface 的 root 里没有工作台名）。
 */
export function docFromOps(ops: ArtifactOperation[], title?: string): WorkbenchDoc | null {
  // 保存一次修改 = 追加一条新的 createSurface；回放时最后一条全量重建覆盖前面的。
  // 不用 findLast：target 是 ES2020，CI 的类型检查不认这个方法。
  let create: ArtifactOperation | undefined;
  for (const op of ops) {
    if (op && typeof op === "object" && "createSurface" in op) create = op;
  }
  if (!create || typeof create !== "object") return null;
  const surface = create.createSurface as Node;
  if (!surface || str(surface.catalogId) !== WORKBENCH_CATALOG_ID) return null;
  const components = Array.isArray(surface.components) ? surface.components as Node[] : [];
  const byId = new Map(components.filter(node => node && typeof node === "object" && str(node.id)).map(node => [str(node.id), node]));
  const root = byId.get("root");
  if (!root || str(root.component) !== "WorkbenchPage") return null;

  const modules: WorkbenchModule[] = [];
  for (const id of strList(root.children, MAX_MODULES)) {
    const node = byId.get(id);
    if (!node || str(node.component) !== "ModuleCard") continue;
    const titleText = str(node.title);
    if (!titleText) continue;
    const items = strList(node.items, 12);
    const metrics: WorkbenchMetric[] = (Array.isArray(node.metrics) ? node.metrics : [])
      .map(raw => {
        if (!raw || typeof raw !== "object") return null;
        const metric = raw as Node;
        const label = str(metric.label);
        if (!label) return null;
        const value = str(metric.value);
        const note = str(metric.note);
        return { label, ...(value ? { value } : {}), ...(note ? { note } : {}) };
      })
      .filter((metric): metric is WorkbenchMetric => metric !== null);
    const blocks = strList(node.children, 2)
      .map(childId => byId.get(childId))
      .filter((child): child is Node => Boolean(child))
      .map(readBlockNode)
      .filter((block): block is WorkbenchBlock => block !== null);
    if (!items.length && !metrics.length && !blocks.length) continue;
    const source = str(node.source);
    modules.push({
      title: titleText,
      items,
      ...(metrics.length ? { metrics } : {}),
      ...(blocks.length ? { blocks } : {}),
      ...(source ? { source } : {}),
    });
  }
  if (!modules.length) return null;
  const purpose = str(root.purpose);
  const name = str(title) || "工作台";
  return { name, ...(purpose ? { purpose } : {}), modules };
}
