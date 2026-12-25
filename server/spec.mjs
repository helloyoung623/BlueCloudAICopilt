// PageSpec 的轻校验与规范化（纯函数，零依赖，可单测）。
//
// 只判「合不合法」，不判「够不够复杂」、不判「和上次像不像」：
// 没有节点数下限、没有树深下限、没有"必须换布局"，也不因结构雷同而重生成。
// 上限是必要的：一次生成最多 40 个节点、6 层嵌套，防止模型把页面写成无限树。
//
// 为什么校验这么严（尤其是「未声明的 prop 直接判错」）：
// 实测 CopilotKit 的 validateOperation 只要看到目录 schema 里没有的 prop，
// 就把整个 createSurface 拒掉 —— 不是拒那一个节点，是整页空白且不抛错。
// 与其让它在浏览器里静默消失，不如在这里明确报出来，让模型改一次。

export const SPEC_COMPONENTS = {
  Page: {
    props: ['title', 'purpose', 'density'],
    required: [],
    slots: { children: 'multiple' },
    hint: '页面根。密度 normal/compact，其余参数只作语义，不参与排版。',
  },
  Section: {
    props: ['title', 'description', 'tone', 'divider', 'sample'],
    required: [],
    slots: { children: 'multiple', actions: 'single' },
    hint: '无边框分区。tone=normal/muted/alert；sample=true 时标题旁显示「示例数据」。',
  },
  GridRow: {
    props: ['cols', 'spans', 'gap'],
    required: [],
    slots: { children: 'multiple' },
    hint: '横向网格。cols=1~4；spans 与 children 顺序一一对应，表示每块跨几列。',
  },
  Split: {
    props: ['ratio', 'gap'],
    required: [],
    slots: { left: 'single', right: 'single' },
    hint: '左右主从。ratio=1:2 / 1:1 / 2:1 / 1:3。',
  },
  ChartBlock: {
    props: ['title', 'kind', 'labels', 'values', 'unit', 'sample'],
    required: ['title', 'kind', 'labels', 'values'], slots: {},
    hint: '独立图表卡片直接放 Page 或 GridRow 下。kind 选 rings（2~3项百分比目标）、donut（2~5项构成）、trend（2~26期趋势）、heatmap（按周活动）、area / bars / line（迷你指标卡）、radar（3~8项百分制评分）、funnel（递减漏斗）。labels 是短标签数组，values 是等长非负数数组，heatmap 每个周标签对应周一到周日7个数。无真实数据设 sample=true。',
  },
  TableBlock: { props: ['columns', 'rows'], required: ['columns', 'rows'], slots: {}, hint: '多行同类数据。' },
  ListBlock: { props: ['entries'], required: ['entries'], slots: {}, hint: '带状态的条目清单。' },
  ProgressBlock: { props: ['bars'], required: ['bars'], slots: {}, hint: '0~100 的占比。' },
  TimelineBlock: { props: ['events'], required: ['events'], slots: {}, hint: '按时间排的事件。' },
  FieldsBlock: { props: ['items'], required: ['items'], slots: {}, hint: '只有字段名、还没有数据时用。' },
}

export const SPEC_MAX_NODES = 40
export const SPEC_MAX_DEPTH = 6
const MAX_TEXT = 200

const text = (value, max = MAX_TEXT) => {
  if (typeof value !== 'string') return ''
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

const idOf = value => {
  const raw = typeof value === 'string' ? value.trim() : ''
  // id 会写进 A2UI 组件表，只保留安全字符；空 id 直接判错
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '')
  return safe.slice(0, 24)
}

// ── 内容块参数的归一 ────────────────────────────────────────────────────────
// 前端组件用 zod 声明 props，解析失败这一块就整块丢掉（页面缺一角，且不报错）。
// 模型写的最常见「差一点」：状态写中文（"待审批"）、gap 写 "medium"、表格行列对不齐、
// 条目里多带 id。这些都不该算结构错误，在这里就地改写成合法值。

const LIST_STATUS = new Set(['ok', 'warn', 'risk', 'todo'])
const STATUS_ALIAS = {
  ok: 'ok', 正常: 'ok', 完成: 'ok', 已完成: 'ok', 通过: 'ok', 已通过: 'ok', 已批准: 'ok',
  warn: 'warn', 注意: 'warn', 进行中: 'warn', 处理中: 'warn', 待跟进: 'warn',
  risk: 'risk', 风险: 'risk', 逾期: 'risk', 阻塞: 'risk', 异常: 'risk', 驳回: 'risk', 预警: 'risk',
  todo: 'todo', 待办: 'todo', 待审批: 'todo', 待处理: 'todo', 未开始: 'todo', 排队中: 'todo',
}

const asList = value => (Array.isArray(value) ? value : [])

function statusOf(value) {
  const raw = text(value, 12).toLowerCase()
  if (!raw) return ''
  return STATUS_ALIAS[raw] ?? STATUS_ALIAS[text(value, 12)] ?? (LIST_STATUS.has(raw) ? raw : '')
}

function normalizeEntries(raw) {
  const out = []
  for (const entry of asList(raw)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const title = text(entry.title ?? entry.label ?? entry.name, 40)
    if (!title) continue
    const meta = text(entry.meta ?? entry.note ?? entry.detail ?? entry.subtitle, 60)
    const status = statusOf(entry.status ?? entry.state)
    out.push({ title, ...(meta ? { meta } : {}), ...(status ? { status } : {}) })
    if (out.length >= 6) break
  }
  return out
}

function normalizeBars(raw) {
  const out = []
  for (const bar of asList(raw)) {
    if (!bar || typeof bar !== 'object') continue
    const label = text(bar.label ?? bar.title ?? bar.name, 24)
    const value = Number(bar.value ?? bar.percent ?? bar.ratio)
    if (!label || !Number.isFinite(value)) continue
    out.push({ label, value: Math.max(0, Math.min(100, Math.round(value))) })
    if (out.length >= 5) break
  }
  return out
}

function normalizeEvents(raw) {
  const out = []
  for (const event of asList(raw)) {
    if (!event || typeof event !== 'object') continue
    const title = text(event.title ?? event.label ?? event.name, 40)
    if (!title) continue
    const time = text(event.time ?? event.date ?? event.when, 16)
    const detail = text(event.detail ?? event.meta ?? event.note, 80)
    out.push({ time, title, ...(detail ? { detail } : {}) })
    if (out.length >= 6) break
  }
  return out
}

/**
 * 表格归一：两种写法都认 ——
 * ① 纯字符串表头 + 单元格数组：columns:["区域","业绩"], rows:[["上海","100万"]]
 * ② 列定义 + 按字段取值：columns:[{label:"区域",field:"region"}], rows:[{region:"上海"}]
 * ②是模型最顺手的写法，不认就等于整块表格画不出来。
 */
function normalizeTable(props) {
  const rawColumns = asList(props.columns)
  const pairs = []
  for (const column of rawColumns) {
    if (column && typeof column === 'object' && !Array.isArray(column)) {
      const label = text(column.label ?? column.title ?? column.name ?? column.field, 12)
      if (!label) continue
      pairs.push({ label, key: text(column.field ?? column.key ?? '', 24) })
    } else {
      const label = text(column, 12)
      if (label) pairs.push({ label, key: '' })
    }
    if (pairs.length >= 5) break
  }
  const columns = pairs.map(pair => pair.label)
  const rows = []
  for (const row of asList(props.rows)) {
    let cells = []
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      // 按列定义里的 field 取值；没有 field 时按表头顺序取值，取不到留空
      cells = pairs.map(pair => {
        const value = pair.key ? row[pair.key] : undefined
        if (value !== undefined && value !== null) return text(value, 40)
        return ''
      })
      if (!cells.some(Boolean)) cells = Object.values(row).map(value => text(value, 40))
    } else {
      cells = asList(row).map(cell => {
        // 单元格也可能写成 {name, value}：取 value，没有就用 name
        if (cell && typeof cell === 'object' && !Array.isArray(cell)) {
          return text(cell.value ?? cell.text ?? cell.name ?? cell.label, 40)
        }
        return text(cell, 40)
      })
    }
    if (!cells.some(Boolean)) continue
    // 单元格数量对不齐时按表头补齐/截断：前端表格不会错列
    rows.push(columns.map((_, index) => cells[index] ?? ''))
    if (rows.length >= 6) break
  }
  return { columns, rows: columns.length ? rows : [] }
}

/** FieldsBlock 的每一条都渲染成一个小标签：字符串直接用，{name,value} 拼成「名 · 值」。 */
function normalizeFields(raw) {
  const out = []
  for (const item of asList(raw)) {
    let label = ''
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const name = text(item.name ?? item.label ?? item.title ?? item.field, 24)
      const value = text(item.value ?? item.detail ?? item.text, 24)
      label = name && value ? `${name} · ${value}` : name || value
    } else {
      label = text(item, 24)
    }
    if (!label) continue
    out.push(text(label, 40))
    if (out.length >= 8) break
  }
  return out
}

/** 按组件把「差一点」的参数改成前端 schema 能过的形状。 */
function normalizeBlockProps(component, props) {
  if (component === 'ListBlock') props.entries = normalizeEntries(props.entries)
  else if (component === 'TableBlock') {
    const table = normalizeTable(props)
    props.columns = table.columns
    props.rows = table.rows
  } else if (component === 'ProgressBlock') props.bars = normalizeBars(props.bars)
  else if (component === 'TimelineBlock') props.events = normalizeEvents(props.events)
  else if (component === 'FieldsBlock') props.items = normalizeFields(props.items)
  return props
}

function parseChartNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[,，\s%％]/g, '')
    if (!cleaned) return NaN
    const num = Number(cleaned)
    return Number.isFinite(num) ? num : NaN
  }
  return NaN
}

function normalizeChart(props) {
  const limits = { rings: 3, donut: 5, trend: 26, heatmap: 26, area: 26, bars: 26, line: 26, radar: 8, funnel: 6 }
  const kind = typeof props.kind === 'string' ? props.kind.trim().toLowerCase() : ''
  props.kind = kind
  if (!Object.hasOwn(limits, kind)) return

  let labels = asList(props.labels).map(label => text(String(label ?? ''), 24)).filter(Boolean)
  let values = asList(props.values).map(parseChartNumber).filter(Number.isFinite).map(v => Math.max(0, v))
  const maxLabels = limits[kind]

  if (kind === 'heatmap') {
    if (labels.length > maxLabels) labels = labels.slice(0, maxLabels)
    const maxValues = labels.length * 7
    if (values.length > maxValues) {
      values = values.slice(0, maxValues)
    } else if (values.length < maxValues) {
      const fullWeeks = Math.floor(values.length / 7)
      if (fullWeeks >= 2) {
        labels = labels.slice(0, fullWeeks)
        values = values.slice(0, fullWeeks * 7)
      }
    }
  } else {
    const minLabels = kind === 'radar' ? 3 : 2
    const aligned = Math.min(labels.length, values.length, maxLabels)
    if (aligned >= minLabels) {
      labels = labels.slice(0, aligned)
      values = values.slice(0, aligned)
    }
    if (kind === 'rings' || kind === 'radar') {
      values = values.map(v => Math.min(100, v))
    }
    if (kind === 'funnel' && labels.length === values.length) {
      const sorted = labels.map((label, index) => ({ label, value: values[index] }))
        .sort((a, b) => b.value - a.value)
      labels = sorted.map(item => item.label)
      values = sorted.map(item => item.value)
    }
  }

  props.labels = labels
  props.values = values
}

function cleanProps(component, rawProps, errors, nodeId) {
  const spec = SPEC_COMPONENTS[component]
  const input = rawProps && typeof rawProps === 'object' && !Array.isArray(rawProps) ? rawProps : {}
  const out = {}
  for (const [key, value] of Object.entries(input)) {
    if (!spec.props.includes(key)) {
      errors.push(`节点 ${nodeId}（${component}）带了未声明的 prop「${key}」；只允许 ${spec.props.join(' / ') || '无'}`)
      continue
    }
    if (value === undefined || value === null) continue
    if (key === 'cols') {
      const cols = Number(value)
      if (Number.isFinite(cols)) out.cols = Math.max(1, Math.min(4, Math.round(cols)))
      continue
    }
    if (key === 'gap') {
      // 前端要的是像素数：模型爱写 "medium" / "small"，看不懂就丢掉用默认值
      const gap = Number(value)
      if (Number.isFinite(gap)) out.gap = Math.max(0, Math.min(48, Math.round(gap)))
      continue
    }
    if (key === 'spans') {
      if (Array.isArray(value)) out.spans = value.map(item => Math.max(1, Math.min(4, Math.round(Number(item) || 1))))
      continue
    }
    if (key === 'divider' || key === 'sample') {
      out[key] = Boolean(value)
      continue
    }
    if (key === 'tone') {
      const tone = text(value, 12)
      if (tone === 'normal' || tone === 'muted' || tone === 'alert') out.tone = tone
      continue
    }
    if (key === 'density') {
      const density = text(value, 12)
      if (density === 'normal' || density === 'compact') out.density = density
      continue
    }
    if (key === 'ratio') {
      const ratio = text(value, 8)
      if (['1:2', '1:1', '2:1', '1:3'].includes(ratio)) out.ratio = ratio
      continue
    }
    if (Array.isArray(value)) {
      out[key] = value
      continue
    }
    out[key] = typeof value === 'string' ? text(value, key === 'description' ? 160 : 60) : value
  }
  if (component === 'ChartBlock') {
    normalizeChart(out)
    const limits = { rings: 3, donut: 5, trend: 26, heatmap: 26, area: 26, bars: 26, line: 26, radar: 8, funnel: 6 }
    const { kind, labels, values } = out
    if (!text(out.title) || typeof kind !== 'string' || !Object.hasOwn(limits, kind)
      || !Array.isArray(labels) || labels.length < 2 || labels.length > limits[kind]
      || !labels.every(label => text(label))
      || !Array.isArray(values) || values.length !== labels.length * (kind === 'heatmap' ? 7 : 1)
      || !values.every(value => Number.isFinite(value) && value >= 0)
      || (['rings', 'radar'].includes(kind) && values.some(value => value > 100))
      || (kind === 'radar' && labels.length < 3)
      || (kind === 'funnel' && values.some((value, index) => index > 0 && value > values[index - 1]))) {
      errors.push(`节点 ${nodeId} 的图表类型、标签或数值不匹配`)
    }
    out.sample = input.sample !== false
    out.unit = text(out.unit, 8)
  }
  normalizeBlockProps(component, out)
  for (const key of spec.required) {
    const value = out[key]
    const missing = value === undefined || (Array.isArray(value) && value.length === 0)
    if (missing) errors.push(`节点 ${nodeId}（${component}）缺少必填 prop「${key}」`)
  }
  return out
}

/**
 * 把「嵌套组件树」转成扁平的 nodes + slots。
 *
 * 为什么要有这一层：实测 glm-4-flash 写「节点表 + id 引用」这种图结构很不可靠
 * （会把边写成 `{id, slots}` 的重复条目、指向自己、甚至忘了 component），
 * 但写嵌套 JSON 很自然。所以工具层收的是嵌套树，内部仍转成 nodes/slots ——
 * 前端、校验、留档都用同一种规范形状。
 */
function treeToRaw(page) {
  let tree = page.tree;
  // 模型有时候把根节点写成数组（tree:[{component:"Page",…}]）：能拆就拆，别整页白跑。
  if (Array.isArray(tree)) {
    const list = tree.filter(item => item && typeof item === "object" && !Array.isArray(item));
    if (!list.length) return page;
    tree = list.length === 1 && list[0].component === "Page"
      ? list[0]
      : { component: "Page", children: list };
  }
  if (!tree || typeof tree !== "object") return page;
  const nodes = [];
  let counter = 0;
  // 模型有两种写法：干净的 {component, children:[…]}，或者 A2UI 味儿的 {component, slots:{children:[…]}}。
  // 两种都得认 —— 认不出 slots 就等于「根节点没有子节点」，整页白跑。
  const childrenOf = node => {
    if (Array.isArray(node.children)) return node.children;
    if (node.slots && Array.isArray(node.slots.children)) return node.slots.children;
    return [];
  };
  const sideOf = (node, name) => {
    if (node[name] && typeof node[name] === "object") return node[name];
    if (node.slots && node.slots[name] && typeof node.slots[name] === "object") return node.slots[name];
    return undefined;
  };
  const walk = node => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return null;
    const component = typeof node.component === "string" ? node.component : "";
    const id = counter === 0 ? "root" : `n${counter}`;
    counter += 1;
    const entry = { id, component };
    if (node.props && typeof node.props === "object") entry.props = node.props;
    if (Number.isFinite(Number(node.span))) entry.span = Number(node.span);
    nodes.push(entry);
    const slots = {};
    const children = childrenOf(node);
    if (children.length) {
      const refs = children.map(walk).filter(Boolean);
      // Split 没有 children 槽：模型十有八九把两栏直接写成 children:[左, 右]。
      // 这不是结构错，是同一个意思的另一种写法 —— 映射成 left/right，
      // 不为此浪费一次「修复」重试；多出来的子节点自然从根不可达，会带 warning 被丢掉。
      if (component === "Split") {
        if (refs.length) slots.left = refs[0];
        if (refs.length > 1) slots.right = refs[1];
      } else if (refs.length) {
        slots.children = refs;
      }
    }
    for (const name of ["left", "right"]) {
      const ref = walk(sideOf(node, name));
      if (ref) slots[name] = ref;
    }
    if (Object.keys(slots).length) entry.slots = slots;
    return id;
  };
  walk(tree);
  const { tree: _tree, ...rest } = page;
  return { ...rest, root: "root", nodes };
}

/**
 * 把「内联嵌套」摊平成同一张节点表。
 *
 * 模型很爱把子节点整个对象塞进 slots（`children: [{id,component,...}]`），
 * 这本来是我们的格式（slots 只放 id）。与其为此重试一次，不如在这里直接摊平：
 * 内联对象当成节点收进来，槽里换成它的 id。摊平后仍然走同一套校验。
 */
function flattenNodes(list) {
  const queue = [...list];
  const out = [];
  const seen = new Set();
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    if (seen.has(node)) continue;
    seen.add(node);
    const clone = { ...node };
    if (clone.slots && typeof clone.slots === "object" && !Array.isArray(clone.slots)) {
      const slots = {};
      for (const [name, value] of Object.entries(clone.slots)) {
        const inline = [];
        const pick = item => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && !Array.isArray(item)) {
            inline.push(item);
            return typeof item.id === "string" ? item.id : undefined;
          }
          return undefined;
        };
        if (Array.isArray(value)) {
          slots[name] = value.map(pick).filter(item => typeof item === "string");
        } else {
          const id = pick(value);
          if (id) slots[name] = id;
        }
        queue.push(...inline);
      }
      clone.slots = slots;
    }
    out.push(clone);
  }
  return out;
}

/** 读一个节点的 slots（只留白名单里的槽、过滤指向自己的无效边）。 */
function readSlots(component, rawSlots, nodeId, errors, warnings) {
  const slots = {}
  const input = rawSlots && typeof rawSlots === 'object' && !Array.isArray(rawSlots) ? rawSlots : {}
  const dropSelf = name => warnings.push(`节点 ${nodeId} 的槽「${name}」指向自己，已忽略`)
  for (const [name, value] of Object.entries(input)) {
    const kind = SPEC_COMPONENTS[component].slots[name]
    if (!kind) {
      errors.push(`节点 ${nodeId}（${component}）没有槽「${name}」；只允许 ${Object.keys(SPEC_COMPONENTS[component].slots).join(' / ') || '无'}`)
      continue
    }
    if (kind === 'single') {
      const childId = idOf(value)
      if (!childId) errors.push(`节点 ${nodeId} 的槽「${name}」需要单个节点 id`)
      else if (childId === nodeId) dropSelf(name)
      else slots[name] = childId
      continue
    }
    if (!Array.isArray(value)) {
      errors.push(`节点 ${nodeId} 的槽「${name}」需要 id 数组`)
      continue
    }
    const ids = value.map(idOf).filter(Boolean)
    if (ids.length !== value.length) errors.push(`节点 ${nodeId} 的槽「${name}」里有非法 id`)
    const unique = [...new Set(ids)].filter(ref => ref !== nodeId)
    if (unique.length !== new Set(ids).size) dropSelf(name)
    slots[name] = unique
  }
  return slots
}

/** 把「只有 slots 的重复条目」并进已有节点（模型常把边单独写成一条）。 */
function mergeSlots(target, rawSlots, errors, warnings) {
  const extra = readSlots(target.component, rawSlots, target.id, errors, warnings)
  for (const [name, value] of Object.entries(extra)) {
    const prev = target.slots[name]
    if (prev === undefined) {
      target.slots[name] = value
    } else if (Array.isArray(prev) && Array.isArray(value)) {
      target.slots[name] = [...new Set([...prev, ...value])]
    }
  }
}

const LARGE_CHARTS = new Set(['heatmap', 'trend', 'radar', 'rings', 'donut', 'funnel'])

/**
 * 布局体检与自动修复（纯规则，不拒整页）：
 * - Split 里放了 GridRow 或多张/大图表时，改成纵向 GridRow(cols=1)，防止第一排被挤成细条畸形。
 * - GridRow 列数超过子节点数时收敛，避免右侧出现空白列。
 * - GridRow 里包含大图表（rings/donut/radar/funnel/trend/heatmap）且列数 >= 3 时，
 *   收敛到 cols=2（热力图/长趋势收敛到 cols=1），避免雷达图/环图缩成蚂蚁大小。
 */
function normalizeLayout(order, nodes, warnings) {
  const countCharts = (id, seen = new Set()) => {
    if (seen.has(id)) return []
    seen.add(id)
    const node = nodes.get(id)
    if (!node) return []
    if (node.component === 'ChartBlock') return [node.props.kind]
    const out = []
    for (const value of Object.values(node.slots ?? {})) {
      for (const ref of Array.isArray(value) ? value : [value]) {
        out.push(...countCharts(ref, seen))
      }
    }
    return out
  }
  const hasMultiGrid = (id, seen = new Set()) => {
    if (seen.has(id)) return false
    seen.add(id)
    const node = nodes.get(id)
    if (!node) return false
    if (node.component === 'GridRow') {
      const count = Array.isArray(node.slots?.children) ? node.slots.children.length : 0
      if (count >= 2) return true
    }
    for (const value of Object.values(node.slots ?? {})) {
      for (const ref of Array.isArray(value) ? value : [value]) {
        if (hasMultiGrid(ref, seen)) return true
      }
    }
    return false
  }

  for (const id of order) {
    const node = nodes.get(id)
    if (!node) continue

    if (node.component === 'Split') {
      const leftId = node.slots?.left
      const rightId = node.slots?.right
      const sides = [leftId, rightId].filter(Boolean)
      const shouldStack = sides.some(sideId => {
        const charts = countCharts(sideId)
        return hasMultiGrid(sideId) || charts.length >= 2 || charts.some(kind => LARGE_CHARTS.has(kind))
      })
      if (shouldStack) {
        node.component = 'GridRow'
        node.props = { cols: 1, gap: node.props?.gap ?? 16 }
        node.slots = { children: sides }
        warnings.push(`节点 ${id} 的 Split 内含多列或大图表，已自动改为纵向堆叠避免挤压变形`)
      }
      continue
    }

    if (node.component === 'GridRow') {
      const children = Array.isArray(node.slots?.children) ? node.slots.children : []
      if (!children.length) continue
      const currentCols = Number.isFinite(node.props?.cols) ? node.props.cols : children.length
      let nextCols = Math.max(1, Math.min(4, Math.round(currentCols), children.length))
      const chartKinds = children.flatMap(childId => countCharts(childId))
      const hasWideChart = chartKinds.some(kind => kind === 'heatmap' || kind === 'trend')
      const hasLargeChart = chartKinds.some(kind => LARGE_CHARTS.has(kind))
      if (hasWideChart && nextCols > 2) {
        nextCols = 1
        warnings.push(`节点 ${id} 含宽幅趋势/热力图，已自动收敛为 1 列`)
      } else if (hasLargeChart && nextCols > 2) {
        nextCols = 2
        warnings.push(`节点 ${id} 含大图表，已自动收敛为 2 列避免畸变`)
      }
      node.props.cols = nextCols
      if (Array.isArray(node.props.spans)) {
        node.props.spans = node.props.spans.map(span => Math.max(1, Math.min(nextCols, span)))
      }
    }
  }
}

/**
 * 校验并规范化 PageSpec。
 * 返回 { ok, spec, errors, warnings }：errors 非空即不合法（交给上层做一次修复）。
 */
export function normalizeSpec(input) {
  const errors = []
  const warnings = []
  const rawInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  // 工具层收的是嵌套树（page.tree），这里先转成 nodes/slots 再统一校验。
  const raw = treeToRaw(rawInput)
  if (!raw || !Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    return { ok: false, spec: null, errors: ['page.nodes 必须是节点数组且至少有一个节点'], warnings }
  }
  // 内联嵌套先摊平，再按同一套规则校验（摊平后节点数可能变多，上限在这里也算）
  const flatNodes = flattenNodes(raw.nodes)
  if (flatNodes.length > SPEC_MAX_NODES) {
    errors.push(`节点数 ${flatNodes.length} 超过上限 ${SPEC_MAX_NODES}`)
  }

  const nodes = new Map()
  for (const entry of flatNodes) {
    if (!entry || typeof entry !== 'object') continue
    const id = idOf(entry.id)
    const component = text(entry.component, 40)
    if (!id) {
      errors.push('存在没有 id（或 id 含非法字符）的节点')
      continue
    }
    if (!component) {
      // 模型把「边」写成独立条目：{id, slots:{children:[...]}}。并进已存在的节点。
      const existing = nodes.get(id)
      if (!existing) {
        errors.push(`节点 ${id} 缺少 component`)
        continue
      }
      mergeSlots(existing, entry.slots, errors, warnings)
      continue
    }
    if (!SPEC_COMPONENTS[component]) {
      errors.push(`节点 ${id} 用了未登记的组件「${component}」`)
      continue
    }
    if (nodes.has(id)) {
      // multiple 槽按 id 去重，重名会让第二个节点根本不渲染
      errors.push(`节点 id 重复：${id}`)
      continue
    }
    const props = cleanProps(component, entry.props, errors, id)
    const slots = readSlots(component, entry.slots, id, errors, warnings)
    nodes.set(id, {
      id,
      component,
      props,
      slots,
      span: Number.isFinite(Number(entry.span)) ? Math.max(1, Math.min(4, Math.round(Number(entry.span)))) : undefined,
    })
  }

  const root = idOf(raw.root) || 'root'
  if (!nodes.has(root)) errors.push(`根节点「${root}」不存在`)
  // 槽里引用的 id 必须存在；不存在的引用会让 surface 建不起来
  for (const node of nodes.values()) {
    for (const [name, value] of Object.entries(node.slots)) {
      const refs = Array.isArray(value) ? value : [value]
      for (const ref of refs) {
        if (!nodes.has(ref)) errors.push(`节点 ${node.id} 的槽「${name}」引用了不存在的节点「${ref}」`)
      }
    }
  }
  if (errors.length) return { ok: false, spec: null, errors, warnings }

  // 从根做一次 DFS：算深度、抓环、丢掉不可达节点（模型偶尔给孤立节点）
  const order = []
  const depth = new Map()
  const state = new Map()
  const walk = (id, level, trail) => {
    if (state.get(id) === 'open') {
      errors.push(`结构里有环：${[...trail, id].join(' → ')}`)
      return
    }
    if (state.get(id) === 'done') return
    if (level > SPEC_MAX_DEPTH) {
      errors.push(`嵌套超过 ${SPEC_MAX_DEPTH} 层（${[...trail, id].join(' → ')}）`)
      return
    }
    state.set(id, 'open')
    depth.set(id, Math.max(depth.get(id) ?? 0, level))
    order.push(id)
    const node = nodes.get(id)
    for (const value of Object.values(node.slots)) {
      for (const ref of Array.isArray(value) ? value : [value]) walk(ref, level + 1, [...trail, id])
    }
    state.set(id, 'done')
  }
  walk(root, 1, [])
  if (errors.length) return { ok: false, spec: null, errors, warnings }

  // 根节点没有任何子节点不是「不够复杂」，而是「没有页面」：渲染出来就是一块空白。
  // 这不是节点数下限（不限制有几块），只要求至少有一块内容。
  const rootSlots = nodes.get(root)?.slots ?? {}
  const hasContent = Object.values(rootSlots).some(value => (Array.isArray(value) ? value.length > 0 : Boolean(value)))
  if (!hasContent) {
    return { ok: false, spec: null, errors: ['页面根节点没有任何子节点：至少要有内容区块'], warnings }
  }

  const dropped = [...nodes.keys()].filter(id => !depth.has(id))
  if (dropped.length) warnings.push(`有 ${dropped.length} 个节点从根不可达，已丢弃：${dropped.slice(0, 4).join('、')}`)

  normalizeLayout(order, nodes, warnings)

  const spec = {
    title: text(raw.title, 24) || '工作台',
    purpose: text(raw.purpose, 120),
    intent: text(raw.intent, 200),
    root,
    nodes: order.map(id => nodes.get(id)),
    depth: Math.max(...depth.values()),
  }
  if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) spec.data = raw.data
  return { ok: true, spec, errors, warnings }
}

/** 两次都没拿到合法结构时下发的页面：可见、可解释、不是白屏。 */
export function fallbackSpec(reason) {
  const note = text(reason, 140) || '模型这次没有给出合法的页面结构'
  return {
    title: '生成失败',
    purpose: note,
    intent: '没有拿到合法结构，改成一页说明，避免出现空白页面',
    root: 'root',
    nodes: [
      { id: 'root', component: 'Page', props: { title: '生成失败' }, slots: { children: ['sec'] } },
      { id: 'sec', component: 'Section', props: { title: '这次没有生成出可渲染的页面', description: note }, slots: { children: ['hint'] } },
      { id: 'hint', component: 'FieldsBlock', props: { items: ['模型没给出合法结构', '原始输出已记录，可在 playground-runs 查看'] }, slots: {} },
    ],
    depth: 3,
  }
}

/** 给模型看的组件清单（从同一张表派生，避免提示词和校验对不上）。 */
export function specCatalogText() {
  return Object.entries(SPEC_COMPONENTS)
    .map(([name, spec]) => {
      const slots = Object.entries(spec.slots).map(([key, kind]) => `${key}(${kind})`).join(' ')
      const props = spec.props.length ? spec.props.join(', ') : '无'
      return `- ${name}：${spec.hint} props: ${props}${slots ? ` slots: ${slots}` : ''}`
    })
    .join('\n')
}
