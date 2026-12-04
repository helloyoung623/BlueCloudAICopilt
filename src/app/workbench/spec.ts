/**
 * PageSpec：模型直接描述页面结构的格式。
 *
 * 和旧的 WorkbenchDoc 的区别只有一句话：**形状由模型给，不由前端拼**。
 * 节点是任意组件树（nodes + slots），前端只做翻译与渲染，不再有
 * 「Page → ModuleCard → Block」这种唯一骨架。
 *
 * 纯类型 + 纯函数，零框架依赖，能被 Node 测试直接 import（带 .ts 扩展名）。
 */

export type SpecSlotValue = string | string[];

export type SpecNode = {
  id: string;
  component: string;
  props?: Record<string, unknown>;
  slots?: Record<string, SpecSlotValue>;
  /** 仅当父节点是 GridRow 时有意义：这块跨几列（1~4） */
  span?: number;
};

export type PageSpec = {
  title: string;
  purpose?: string;
  /** AI 自述：谁在看、第一眼要看到什么。只用于诊断，不参与渲染 */
  intent?: string;
  root: string;
  nodes: SpecNode[];
  /** 页面级只读模拟数据，组件通过 source/keyField 读，不写回 */
  data?: Record<string, unknown>;
  /** 服务端算好的最大深度，前端调试条直接用 */
  depth?: number;
};

/** 从外部 JSON 里读一份 spec，字段不合法就当没有（不抛错）。 */
export function readPageSpec(input: unknown): PageSpec | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (!nodes.length) return null;
  const root = typeof raw.root === "string" ? raw.root : "";
  if (!root) return null;
  return {
    title: typeof raw.title === "string" ? raw.title : "工作台",
    purpose: typeof raw.purpose === "string" ? raw.purpose : undefined,
    intent: typeof raw.intent === "string" ? raw.intent : undefined,
    root,
    nodes: nodes.filter((node): node is SpecNode => Boolean(node) && typeof node === "object"),
    ...(raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { data: raw.data as Record<string, unknown> } : {}),
    ...(Number.isFinite(Number(raw.depth)) ? { depth: Number(raw.depth) } : {}),
  };
}

export type SpecMetrics = {
  nodes: number;
  depth: number;
  /** 根的第一个子节点组件（"顶层容器"）；只有一个节点时就是根自己 */
  top: string;
  /** 用到的容器组件（按出现顺序去重） */
  containers: string[];
  /** 用到的全部组件（用于算两两差异） */
  components: string[];
  spanUsed: boolean;
  slotsUsed: string[];
  sample: boolean;
};

const CONTAINERS = new Set(["Page", "Section", "GridRow", "Split"]);

/**
 * 结构指纹：只描述"长什么样"，不做判断。
 * 调试条与跑批的 metrics.json 都读这里，保证两边数字一致。
 */
export function specMetrics(spec: PageSpec, slotsByComponent?: Record<string, string[]>): SpecMetrics {
  const byId = new Map(spec.nodes.map(node => [node.id, node]));
  const root = byId.get(spec.root);
  const children = root?.slots?.children;
  const firstChildId = Array.isArray(children) ? children[0] : children;
  const top = (firstChildId && byId.get(firstChildId)?.component) || root?.component || "-";

  const containers: string[] = [];
  const components: string[] = [];
  const slotsUsed = new Set<string>();
  let spanUsed = false;
  let sample = false;
  for (const node of spec.nodes) {
    if (!components.includes(node.component)) components.push(node.component);
    if (CONTAINERS.has(node.component) && !containers.includes(node.component)) containers.push(node.component);
    if (node.component === "GridRow" && Array.isArray(node.props?.spans) && node.props.spans.some(n => Number(n) > 1)) spanUsed = true;
    if (Number(node.span) > 1) spanUsed = true;
    if (node.props?.sample === true) sample = true;
    const declared = slotsByComponent?.[node.component] ?? Object.keys(node.slots ?? {});
    for (const name of declared) if (node.slots?.[name] !== undefined) slotsUsed.add(name);
  }
  return {
    nodes: spec.nodes.length,
    depth: spec.depth ?? 0,
    top,
    containers,
    components,
    spanUsed,
    slotsUsed: [...slotsUsed],
    sample,
  };
}

/** 调试条文案：截图里会带上，看图和看指标能对上。 */
export function specHudText(metrics: SpecMetrics): string {
  const parts = [
    `顶层 ${metrics.top}`,
    `节点 ${metrics.nodes}`,
    `深度 ${metrics.depth}`,
    metrics.spanUsed ? "跨列" : "等宽",
    `示例数据 ${metrics.sample ? "是" : "否"}`,
  ];
  return parts.join(" · ");
}
