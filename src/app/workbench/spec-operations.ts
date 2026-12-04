/**
 * PageSpec → A2UI 操作的纯逻辑（零框架依赖）。
 *
 * 关键约束都来自实测，不是设计偏好：
 *   - 一个 ingest 里只能有一条 createSurface，且**绝不发 deleteSurface**
 *     （实测：deleteSurface 之后 surface 永远建不回来）；
 *   - 根节点 id 必须是引擎常量 "root"；
 *   - 节点上出现目录未声明的 prop，整个 createSurface 会被静默拒掉 → 整页空白，
 *     所以 props 一律先过 catalog.sanitize（用目录自己的 zod schema 过滤）；
 *   - multiple 槽按 id 去重，同 id 只渲染一次 → 转换时保证 id 唯一。
 *
 * props 过滤器与槽位表由调用方注入（catalog.tsx 提供），这样这个文件能单独跑 Node 测试。
 */
import type { ArtifactOperation } from "./artifact";
import { WORKBENCH_SURFACE_ID } from "./operations";
import type { PageSpec } from "./spec";

export type SpecCatalog = {
  /** 组件是否在目录里 */
  has(component: string): boolean;
  /** 组件的槽位表：名字 → single/multiple */
  slots(component: string): Record<string, "single" | "multiple">;
  /** 按目录 schema 过滤 props；不合法返回 null */
  sanitize(component: string, props: Record<string, unknown>): Record<string, unknown> | null;
};

export type SpecConversion = {
  operations: ArtifactOperation[];
  /** 转换过程中被丢掉/改写的地方，写进 errors.json，不静默 */
  problems: string[];
};

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** spec 里的 id → A2UI 组件 id。根节点必须叫 "root"（引擎常量）。 */
function idMapOf(spec: PageSpec, reachable: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const id of reachable) {
    if (id === spec.root) map.set(id, "root");
    else if (id === "root") map.set(id, "n-root");
    else map.set(id, id);
  }
  return map;
}

/** 从根出发做一次 DFS：环、不可达、深度都在这里兜住（服务端已经校验过，这里是第二道）。 */
function walk(spec: PageSpec): { order: string[]; problems: string[] } {
  const byId = new Map(spec.nodes.map(node => [node.id, node]));
  const order: string[] = [];
  const problems: string[] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (id: string, level: number) => {
    if (level > 8) return;
    if (state.get(id) === "open") {
      problems.push(`结构里有环，已跳过：${id}`);
      return;
    }
    if (state.get(id) === "done") return;
    const node = byId.get(id);
    if (!node) return;
    state.set(id, "open");
    order.push(id);
    for (const value of Object.values(node.slots ?? {})) {
      for (const ref of Array.isArray(value) ? value : [value]) visit(ref, level + 1);
    }
    state.set(id, "done");
  };
  visit(spec.root, 1);
  const dropped = spec.nodes.map(node => node.id).filter(id => !state.has(id));
  if (dropped.length) problems.push(`有 ${dropped.length} 个节点不可达，已丢弃`);
  return { order, problems };
}

/**
 * 把组件树翻译成一个 createSurface。
 * 结构不合法（根不在、组件未登记、槽引用断了）都会记进 problems，但不会抛错——
 * playground 宁可少画一块，也不要整页消失。
 */
export function specToOperations(
  spec: PageSpec,
  catalog: SpecCatalog,
  catalogId: string,
): SpecConversion {
  const problems: string[] = [];
  const byId = new Map(spec.nodes.map(node => [node.id, node]));
  const { order, problems: walkProblems } = walk(spec);
  problems.push(...walkProblems);
  if (!order.length) {
    problems.push("根节点不存在，无法生成页面");
    return { operations: [], problems };
  }
  const ids = idMapOf(spec, order);

  const components: ArtifactOperation[] = [];
  for (const id of order) {
    const node = byId.get(id);
    if (!node) continue;
    if (!catalog.has(node.component)) {
      problems.push(`组件「${node.component}」没在目录里，节点 ${id} 已丢弃`);
      continue;
    }
    const declared = catalog.slots(node.component);
    // span 属于"父节点 GridRow 的 spans"，不是子节点自己的 prop；
    // 顺手把它从 props 里摘掉，免得被当成未声明字段（会让整页被拒）。
    const propsInput: Record<string, unknown> = node.props && typeof node.props === "object" ? { ...node.props } : {};
    delete propsInput.span;
    const props = catalog.sanitize(node.component, propsInput);
    if (!props) problems.push(`节点 ${id}（${node.component}）的 props 不合目录声明，已按空 props 渲染`);

    const entry: ArtifactOperation = {
      id: ids.get(id) as string,
      component: node.component,
      ...(props ?? {}),
    };

    for (const [name, kind] of Object.entries(declared)) {
      const value = node.slots?.[name];
      if (value === undefined) continue;
      if (kind === "single") {
        const ref = ids.get(str(value));
        if (ref && byId.has(str(value))) entry[name] = ref;
        else problems.push(`节点 ${id} 的槽「${name}」引用丢失`);
        continue;
      }
      const list = (Array.isArray(value) ? value : [value]).map(str).filter(Boolean);
      const refs = list.map(ref => ids.get(ref)).filter((ref): ref is string => Boolean(ref));
      if (refs.length !== list.length) problems.push(`节点 ${id} 的槽「${name}」有 ${list.length - refs.length} 个引用丢失`);
      if (refs.length) entry[name] = refs;
    }

    // 跨列只能放在父 GridRow 的 spans 上：子节点自带未知 prop 会让整页被拒（实测）
    if (node.component === "GridRow") {
      const children = (Array.isArray(entry.children) ? entry.children as string[] : []);
      const explicit = Array.isArray(props?.spans) ? (props?.spans as number[]) : [];
      const spans = children.map((childId, index) => {
        if (explicit[index]) return Math.max(1, Math.round(explicit[index]));
        const child = spec.nodes.find(item => ids.get(item.id) === childId);
        return Math.max(1, Math.round(Number(child?.span) || 1));
      });
      if (spans.some(span => span > 1)) entry.spans = spans;
    }

    components.push(entry);
  }

  if (!components.length) {
    problems.push("没有任何可渲染的节点");
    return { operations: [], problems };
  }

  return {
    operations: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: WORKBENCH_SURFACE_ID,
          catalogId,
          components,
        },
      },
    ],
    problems,
  };
}
