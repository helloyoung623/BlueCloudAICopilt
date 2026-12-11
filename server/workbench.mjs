// 工作台结构化产出：把「帮我搭建一个项目管理工作台」落成右侧分栏真的能渲染的结构。
//
// 页面组件树走 page-generator.mjs（一次「只输出 JSON」的独立生成）；这里保留的是
// 旧 modules 结构的归一与正文反推，旧卡片、旧入口完全不受影响。

/** create_workbench 工具：结构由模型给，字段名固定，前端直接按模块卡片渲染。 */
export const WORKBENCH_TOOL = {
  type: 'function',
  function: {
    name: 'create_workbench',
    description: [
      '把用户要的工作台（看板 / 仪表盘 / 数据面板）落成右侧预览面板可渲染的结构。',
      '用户要求「搭建 / 构建 / 创建 一个工作台、看板、仪表盘」时必须先调用本工具，再写一两句话说明；',
      '不要把结构再重复罗列进正文，也不要问用户要不要定时更新。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '工作台名称，8~12 字概括，如「项目管理工作台」「销售数据分析工作台」',
        },
        purpose: {
          type: 'string',
          description: '一句话说明这个工作台用来盯什么、谁在看',
        },
        modules: {
          type: 'array',
          description: '3~5 个模块，按使用频次从高到低排',
          items: {
            type: 'object',
            properties: {
              title: {
                type: 'string',
                description: '模块标题，4~8 字名词短语，如「项目概览」「进度看板」「风险预警」',
              },
              items: {
                type: 'array',
                description: '这个模块要展示的字段或指标，2~6 条，每条 2~10 字，写字段名不要写句子',
                items: { type: 'string' },
              },
              metrics: {
                type: 'array',
                description: [
                  '能取到真实数值的指标，0~4 条。只有「指数/个股行情」和「城市天气」两类现在能真的取数，',
                  '其余字段只写进 items 等接入数据源，**绝对不要在这里编数字**。',
                ].join(''),
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: '指标名，2~10 字，如「上证指数」「深圳气温」' },
                    kind: {
                      type: 'string',
                      enum: ['stock', 'weather'],
                      description: 'stock=指数/个股行情（走腾讯财经）；weather=城市天气（走 Open-Meteo）',
                    },
                    query: {
                      type: 'string',
                      description: 'stock 填行情代码或市场别名（上证指数 / 美股 / usNVDA）；weather 填城市名（深圳）',
                    },
                    field: {
                      type: 'string',
                      description: '取哪个数值：stock 可填 price / changePct / change；weather 可填 temperature / humidity / condition。不填按指标名推断',
                    },
                  },
                  required: ['label', 'kind', 'query'],
                },
              },
              blocks: {
                type: 'array',
                description: [
                  '这个模块怎么呈现，1~2 块，按信息形态选，别把同一批内容既写 items 又写 blocks：',
                  'table=多行同类数据（项目清单、订单、任务表）；list=带状态的条目（风险、待办）；',
                  'progress=0~100 的占比（完成度、预算消耗）；timeline=按时间排的事件（里程碑、动态）；',
                  'fields=只有字段名、还没有数据（等接数据源时才用这一种）。',
                  '选 table/list/progress/timeline 时，每一行都必须是真实存在的内容；不知道具体数值就留空字符串，不要编。',
                ].join(''),
                items: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', enum: ['table', 'list', 'progress', 'timeline', 'fields'] },
                    columns: {
                      type: 'array',
                      description: 'type=table：表头，2~5 列，每列 2~6 字，如 ["任务名称","负责人","状态"]',
                      items: { type: 'string' },
                    },
                    rows: {
                      type: 'array',
                      description: 'type=table：数据行，1~6 行，每行的单元格数量与 columns 一致',
                      items: { type: 'array', items: { type: 'string' } },
                    },
                    entries: {
                      type: 'array',
                      description: 'type=list：条目，1~6 条',
                      items: {
                        type: 'object',
                        properties: {
                          title: { type: 'string', description: '条目名，4~16 字' },
                          meta: { type: 'string', description: '副信息，如负责人、截止时间，可省' },
                          status: { type: 'string', enum: ['ok', 'warn', 'risk', 'todo'], description: 'ok=正常 warn=注意 risk=风险 todo=待办' },
                        },
                        required: ['title'],
                      },
                    },
                    bars: {
                      type: 'array',
                      description: 'type=progress：进度条，1~5 条，value 是 0~100 的整数',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string', description: '进度名，2~10 字' },
                          value: { type: 'number', description: '0~100' },
                        },
                        required: ['label', 'value'],
                      },
                    },
                    events: {
                      type: 'array',
                      description: 'type=timeline：事件，1~6 条，按时间先后排',
                      items: {
                        type: 'object',
                        properties: {
                          time: { type: 'string', description: '时间点，如「12/03」「本周」「Q3」' },
                          title: { type: 'string', description: '事件名，4~16 字' },
                          detail: { type: 'string', description: '一句补充，可省' },
                        },
                        required: ['time', 'title'],
                      },
                    },
                    names: {
                      type: 'array',
                      description: 'type=fields：字段名，2~6 条，每条 2~10 字（这几种里只有它能没有真实内容）',
                      items: { type: 'string' },
                    },
                  },
                  required: ['type'],
                },
              },
              source: {
                type: 'string',
                description: '数据来源，短标签：连接器 / 项目资料 / 手动录入 / 数据库。不确定就不填',
              },
            },
            required: ['title'],
          },
        },
      },
      required: [],
    },
  },
}

const MAX_MODULES = 6
const MAX_ITEMS = 8
const MAX_METRICS = 4

// 目前真的能取数的两类来源：行情（腾讯财经）与天气（Open-Meteo），都免 key。
// 其它字段只能等数据源接入，不能编数字。
const METRIC_KINDS = new Set(['stock', 'weather'])
const METRIC_FIELDS = {
  stock: ['price', 'changePct', 'change'],
  weather: ['temperature', 'humidity', 'condition'],
}

// ── 模块的展示形态（blocks）──────────────────────────────────────────────────
// 页面不再是「一张卡只有几个灰标签」：模型按信息形态挑一块来画。
// 这里只做「可信化」——控制长度、丢掉空块、把行列对齐，绝不替模型补内容。

const MAX_BLOCKS = 2
const BLOCK_TYPES = new Set(['table', 'list', 'progress', 'timeline', 'fields'])
const LIST_STATUS = new Set(['ok', 'warn', 'risk', 'todo'])

const textList = (raw, max, limit) =>
  (Array.isArray(raw) ? raw : [])
    .map(item => cleanText(item, limit))
    .filter(Boolean)
    .slice(0, max)

function normalizeTable(entry) {
  const columns = textList(entry.columns, 5, 12)
  const rawRows = Array.isArray(entry.rows) ? entry.rows : []
  if (columns.length < 2) return null
  const rows = []
  for (const row of rawRows) {
    const cells = Array.isArray(row) ? row : []
    // 单元格数量对不齐时按表头补齐/截断，前端表格不会错列
    const normalized = columns.map((_, index) => cleanText(cells[index], 24))
    if (!normalized.some(Boolean)) continue
    rows.push(normalized)
    if (rows.length >= 6) break
  }
  return rows.length ? { type: 'table', columns, rows } : null
}

function normalizeList(entry) {
  const rawEntries = Array.isArray(entry.entries) ? entry.entries : Array.isArray(entry.items) ? entry.items : []
  const entries = []
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue
    const title = cleanText(item.title ?? item.label ?? item.name, 24)
    if (!title) continue
    const meta = cleanText(item.meta ?? item.note ?? item.detail, 32)
    const status = stripTags(item.status).toLowerCase()
    entries.push({ title, ...(meta ? { meta } : {}), ...(LIST_STATUS.has(status) ? { status } : {}) })
    if (entries.length >= 6) break
  }
  return entries.length ? { type: 'list', entries } : null
}

function normalizeProgress(entry) {
  const rawBars = Array.isArray(entry.bars) ? entry.bars : Array.isArray(entry.items) ? entry.items : []
  const bars = []
  for (const item of rawBars) {
    if (!item || typeof item !== 'object') continue
    const label = cleanText(item.label ?? item.title, 20)
    const value = Number(item.value ?? item.percent)
    if (!label || !Number.isFinite(value)) continue
    bars.push({ label, value: Math.max(0, Math.min(100, Math.round(value))) })
    if (bars.length >= 5) break
  }
  return bars.length ? { type: 'progress', bars } : null
}

function normalizeTimeline(entry) {
  const rawEvents = Array.isArray(entry.events) ? entry.events : []
  const events = []
  for (const item of rawEvents) {
    if (!item || typeof item !== 'object') continue
    const title = cleanText(item.title ?? item.label, 24)
    if (!title) continue
    const time = cleanText(item.time ?? item.date, 12)
    const detail = cleanText(item.detail ?? item.meta, 40)
    events.push({ time, title, ...(detail ? { detail } : {}) })
    if (events.length >= 6) break
  }
  return events.length ? { type: 'timeline', events } : null
}

function normalizeBlocks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const type = stripTags(entry.type).toLowerCase()
    if (!BLOCK_TYPES.has(type)) continue
    const block = type === 'table'
      ? normalizeTable(entry)
      : type === 'list'
        ? normalizeList(entry)
        : type === 'progress'
          ? normalizeProgress(entry)
          : type === 'timeline'
            ? normalizeTimeline(entry)
            : (() => {
                const items = textList(entry.names ?? entry.items, MAX_ITEMS, 20)
                return items.length ? { type: 'fields', items } : null
              })()
    if (!block) continue
    out.push(block)
    if (out.length >= MAX_BLOCKS) break
  }
  return out
}

/** 指标声明的归一：kind/query 缺一不可，field 不在白名单就丢掉（回落到按指标名推断）。 */
function normalizeMetrics(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const kind = stripTags(entry.kind).toLowerCase()
    const query = cleanText(entry.query, 32)
    const label = cleanText(entry.label, 16) || query
    if (!METRIC_KINDS.has(kind) || !query || !label) continue
    const field = stripTags(entry.field)
    out.push({ label, kind, query, ...(METRIC_FIELDS[kind].includes(field) ? { field } : {}) })
    if (out.length >= MAX_METRICS) break
  }
  return out
}

// 弱模型经常老老实实把「上证指数」写进 items 就不管了，不会主动声明 metrics。
// 这里按字段名自己认一遍：指数名走白名单（不会误判），天气词把城市名抠出来再取数。
// 认错了也不出假数据——取数失败时指标会被丢掉，模块回到只列字段的样子。
const WEATHER_HINT = /天气|气温|温度|湿度|降雨|降水|风力|空气质量/
const WEATHER_NOISE = /(天气预报|天气状况|天气情况|天气|气温|温度|湿度|降雨|降水|风力|空气质量|状况|情况|预报|今日|今天|明日|明天|最高|最低|平均|指数|数值)/g

/** 「深圳天气状况」→「深圳」；抠不出地名（只剩「气温」）就返回空。 */
function extractPlace(text) {
  const place = stripTags(text)
    .replace(WEATHER_NOISE, ' ')
    .replace(/[的市省区县站]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (place.length < 2 || place.length > 12) return ''
  return /^[\u4e00-\u9fa5a-zA-Z·\s]+$/u.test(place) ? place : ''
}

/**
 * 从字段名反推能取数的指标（模型没声明 metrics 时用）。
 * isStockToken 由调用方注入（tools.mjs 的行情别名表），避免这里再去依赖网络模块。
 */
export function inferWorkbenchMetrics(doc, { isStockToken } = {}) {
  if (!doc || !Array.isArray(doc.modules)) return doc
  const modules = doc.modules.map(module => {
    const declared = Array.isArray(module.metrics) ? module.metrics : []
    // 去重按「来源 + 指标名」：同一个城市的气温/湿度是两条，模型已经写过的同名指标则不再重复加
    const keyOf = metric => `${metric.kind}:${metric.query}:${metric.label}`
    const seen = new Set(declared.map(keyOf))
    const metrics = [...declared]
    const push = metric => {
      if (metrics.length >= MAX_METRICS) return
      const key = keyOf(metric)
      if (seen.has(key)) return
      seen.add(key)
      metrics.push(metric)
    }
    for (const item of module.items ?? []) {
      if (typeof isStockToken === 'function' && isStockToken(item)) {
        push({ label: item, kind: 'stock', query: item })
        continue
      }
      if (!WEATHER_HINT.test(item)) continue
      // 字段里没有地名时，只从**带天气词的模块标题**里取（「深圳天气」可以，「通勤」不行）
      const place = extractPlace(item) || (WEATHER_HINT.test(module.title) ? extractPlace(module.title) : '')
      if (!place) continue
      push({ label: item, kind: 'weather', query: place, field: guessWeatherField(item) })
    }
    return metrics.length ? { ...module, metrics } : module
  })
  return { ...doc, modules }
}

/** 去标签 + 解实体 + 折空白；模型给的文本经常带 markdown 或换行，统一压成一行。 */
function stripTags(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** 截断并清掉装饰性符号（模型爱写「1. 项目概览」「- 项目名称」）。 */
function cleanText(value, max) {
  const text = stripTags(value)
    .replace(/^[#>*\-\u2022\s]+/u, '')
    .replace(/^\d+[.、)]\s*/u, '')
    .trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max).replace(/[，、,。]$/u, '')}…` : text
}

/** 用户原话 → 工作台名称：「帮我搭建一个项目管理工作台」→「项目管理工作台」。 */
export function deriveWorkbenchName(raw) {
  const cleaned = String(raw ?? '')
    .replace(/^(请|帮我|帮忙|麻烦)?\s*/u, '')
    .replace(/^(搭建|构建|创建|生成|做|搭建一个|构建一个|创建一个)\s*/u, '')
    .replace(/^一个\s*/u, '')
    .trim()
  const name = cleaned || String(raw ?? '').trim()
  return name.length > 20 ? `${name.slice(0, 20)}…` : name
}

/**
 * 校验并归一模型给的结构。
 * 弱模型常见的坏输出：modules 是字符串数组、items 缺席、字段名写成 name/label。
 * 这里一律兜住，凑不出至少一个模块就返回 null（由调用方决定追问还是从正文反推）。
 */
export function normalizeWorkbench(input, { fallbackName = '' } = {}) {
  const raw = input && typeof input === 'object' ? input : {}
  const name = cleanText(raw.name, 24) || deriveWorkbenchName(fallbackName) || '工作台'
  const purpose = cleanText(raw.purpose, 120)
  const modules = []
  const list = Array.isArray(raw.modules) ? raw.modules : []
  for (const entry of list) {
    // 模型偶尔把模块写成纯字符串（"项目概览"），没有字段就没法渲染，跳过
    if (!entry || typeof entry !== 'object') continue
    const title = cleanText(entry.title ?? entry.name, 24)
    if (!title) continue
    const rawItems = Array.isArray(entry.items) ? entry.items : Array.isArray(entry.fields) ? entry.fields : []
    const items = rawItems
      .map(item => (typeof item === 'string' ? cleanText(item, 40) : cleanText(item?.label ?? item?.name ?? item?.title, 40)))
      .filter(Boolean)
      .slice(0, MAX_ITEMS)
    const metrics = normalizeMetrics(entry.metrics ?? entry.indicators)
    const blocks = normalizeBlocks(entry.blocks ?? entry.layout)
    // 只有字段、只有能取数的指标、或者有模型挑好的展示形态，都算能画的模块；
    // 三者都没有就没必要占一张卡
    if (!items.length && !metrics.length && !blocks.length) continue
    const source = cleanText(entry.source, 20)
    modules.push({
      title,
      items,
      ...(metrics.length ? { metrics } : {}),
      ...(blocks.length ? { blocks } : {}),
      ...(source ? { source } : {}),
    })
    if (modules.length >= MAX_MODULES) break
  }
  if (!modules.length) return null
  return { name, purpose, modules }
}

/**
 * 从正文 HTML 反推工作台结构：模型没调工具、或者调了但参数坏了时的兜底。
 * 约定来源就是 WORKBENCH_PROMPT 要求的「先一句 <p>，再 3~5 个 <h3> + <ul><li>」。
 */
export function parseWorkbenchFromHtml(html, fallbackName = '') {
  const source = String(html ?? '')
  const sections = source.split(/<h3[^>]*>/i).slice(1)
  const modules = []
  for (const section of sections) {
    const cut = section.search(/<\/h3>/i)
    if (cut === -1) continue
    const title = cleanText(section.slice(0, cut), 24)
    const body = section.slice(cut)
    if (!title) continue
    const items = []
    let sourceTag = ''
    for (const li of body.match(/<li[^>]*>[\s\S]*?<\/li>/gi) ?? []) {
      const text = cleanText(li, 60)
      if (!text) continue
      // 「数据来源：连接器」这类条目不是字段，提成模块的数据来源标签
      const tagged = /^(?:数据)?来源\s*[:：]\s*(.+)$/u.exec(text)
      if (tagged) {
        sourceTag = cleanText(tagged[1], 20)
        continue
      }
      items.push(cleanText(text, 40))
      if (items.length >= MAX_ITEMS) break
    }
    if (!items.length) continue
    modules.push({ title, items, ...(sourceTag ? { source: sourceTag } : {}) })
    if (modules.length >= MAX_MODULES) break
  }
  if (!modules.length) return null
  const firstParagraph = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(source)
  const purpose = firstParagraph ? cleanText(firstParagraph[1], 120) : ''
  return { name: deriveWorkbenchName(fallbackName) || '工作台', purpose, modules }
}

/**
 * 工具执行入口（旧 modules 结构）。
 *
 * 页面组件树不再走工具：create_workbench 的 page 参数已移除，工作台轮次改用
 * server/page-generator.mjs 的一次「只输出 JSON」生成 —— 弱模型在带 page 的工具
 * schema 下经常「有 token、无内容」，成功率在 0%~100% 之间乱跳。
 * 这里只保留原来的模块结构归一，旧路径与旧卡片完全不受影响。
 */
export function buildWorkbench(input, { fallbackText = '' } = {}) {
  const workbench = normalizeWorkbench(input, { fallbackName: fallbackText })
  if (!workbench) {
    return {
      created: false,
      question: '这个工作台想先看哪几个模块？例如项目概览、进度看板、待办清单。',
    }
  }
  return { created: true, workbench }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// ── 真实数值 ──────────────────────────────────────────────────────────────────
// 面板里的字段原本只有名字（「进行中项目数」），看着像占位。现在能取到真实数值的
// 指标会在服务端就取好：行情走腾讯财经、天气走 Open-Meteo，两者都免 key。
// 取不到就保留指标名、不出数值（面板显示「—」），绝不拿编的数字糊上去。

function withTimeout(promise, ms) {
  if (!ms || ms <= 0) return promise
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('取数超时')), ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

const signed = value => (Number(value) > 0 ? `+${value}` : String(value))

/** 模型没给 field 时按指标名推断取哪个数，避免「上证指数」显示成涨跌额。 */
function guessStockField(label) {
  if (/涨幅|涨跌|变化率|percent/i.test(label)) return 'changePct'
  if (/涨跌额|变动额/.test(label)) return 'change'
  return 'price'
}

function guessWeatherField(label) {
  if (/湿度/.test(label)) return 'humidity'
  if (/天气|状况|天况/.test(label)) return 'condition'
  return 'temperature'
}

/** 腾讯行情的时间是 20251203150000 这种紧凑格式，转成「12月03日 15:00」再给面板。 */
function formatQuoteTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(value ?? ''))
  if (!match) return String(value ?? '').trim()
  const [, , month, day, hour, minute] = match
  return `${Number(month)}月${day}日 ${hour}:${minute}`
}

async function resolveMetric(metric, { fetchQuote, fetchWeather, timeoutMs }) {
  const { label } = metric
  try {
    if (metric.kind === 'stock') {
      if (typeof fetchQuote !== 'function') return { label }
      const output = await withTimeout(Promise.resolve(fetchQuote(metric.query)), timeoutMs)
      const quote = Array.isArray(output?.quotes) ? output.quotes[0] : null
      if (!quote) return { label }
      const field = metric.field ?? guessStockField(label)
      const value = field === 'changePct'
        ? `${signed(quote.changePct)}%`
        : field === 'change'
          ? signed(quote.change)
          : String(quote.price)
      // 指标名通常就是标的名（「上证指数」），重名就不重复，只留时间和更精确的名称
      const note = [quote.name && quote.name !== label ? quote.name : '', formatQuoteTime(quote.observedAt)]
        .filter(Boolean)
        .join(' · ')
      return { label, value, ...(note ? { note } : {}) }
    }
    if (metric.kind === 'weather') {
      if (typeof fetchWeather !== 'function') return { label }
      const output = await withTimeout(Promise.resolve(fetchWeather(metric.query, 1)), timeoutMs)
      if (!output) return { label }
      const value = output[metric.field ?? guessWeatherField(label)]
      if (!value) return { label }
      // 地点 + 今日温度区间（状况已经在数值里，不在备注里重复一遍）
      const range = output.todayLow && output.todayHigh ? `${output.todayLow}~${output.todayHigh}` : ''
      const note = [output.location, range].filter(Boolean).join(' · ')
      return { label, value: String(value), ...(note ? { note } : {}) }
    }
    return { label }
  } catch {
    // 网络不通 / 代码不认识：这一项退回「只有名字」，不影响其它指标和其它模块
    return { label }
  }
}

/**
 * 给结构补真实数值。fetcher 由调用方注入（tools.mjs 的行情/天气实现），
 * 单测里换成假的，不碰网络。
 */
export async function enrichWorkbenchMetrics(doc, { fetchQuote, fetchWeather, timeoutMs = 6000 } = {}) {
  if (!doc || !Array.isArray(doc.modules)) return doc
  // 同一标的/城市在多个模块里出现时只取一次数（反推出来的指标尤其容易重复）。
  // field 也算进 key：「深圳气温」和「深圳湿度」查的是同一个城市，但取的是不同数值。
  const cache = new Map()
  const cached = (metric, load) => {
    const key = `${metric.kind}:${metric.query}:${metric.field ?? ''}`
    if (!cache.has(key)) cache.set(key, load())
    return cache.get(key)
  }
  const modules = await Promise.all(doc.modules.map(async module => {
    const metrics = Array.isArray(module.metrics) ? module.metrics : []
    if (!metrics.length) return module
    const resolved = await Promise.all(metrics.map(metric => cached(metric, () => resolveMetric(metric, { fetchQuote, fetchWeather, timeoutMs }))))
    // 一个数值都没取到（离线）时不留一片「—」，回到只列字段的样子
    return resolved.some(item => item.value) ? { ...module, metrics: resolved } : { ...module, metrics: undefined }
  }))
  return { ...doc, modules: modules.map(({ metrics, ...module }) => (metrics ? { ...module, metrics } : module)) }
}

/**
 * 工作台轮次的正文收口：细节已经全在右侧面板里，正文只该说清「这是什么、有几块、下一步」。
 * 弱模型爱把每个模块的字段整段复述一遍（正文和面板重复、又长又像清单），
 * 超过一句半时就换成按结构生成的两句话。
 */
export function composeWorkbenchAnswer(doc) {
  const titles = doc.modules.map(module => module.title).filter(Boolean).join("、")
  const purpose = String(doc.purpose ?? "").trim().replace(/[。.]$/u, "")
  const lead = purpose ? `已按「${doc.name}」搭好工作台。${purpose}。` : `已按「${doc.name}」搭好工作台。`
  const live = doc.modules.reduce(
    (sum, module) => sum + (module.metrics ?? []).filter(metric => metric.value).length,
    0,
  )
  const tail = live
    ? `分${escapeHtml(titles)}共 ${doc.modules.length} 个模块，其中 ${live} 个指标已是实时数值；其余字段接入数据源后同理会显示数值。`
    : `分${escapeHtml(titles)}共 ${doc.modules.length} 个模块，右侧面板能直接看到每个模块要盯的字段；补上数据源后就会显示实时数值。`
  return [`<p>${escapeHtml(lead)}</p>`, `<p>${tail}</p>`].join("")
}

/**
 * spec 轮次的正文收口：页面细节都在右侧面板，正文只说清「这是什么 + 编排思路」。
 * intent 是模型自己写的设计理由，放在这里能让用户一眼对上"它想做什么"和"实际画成什么"。
 */
export function composeSpecAnswer(spec) {
  const title = escapeHtml(spec.title || '工作台')
  const purpose = escapeHtml(String(spec.purpose ?? '').replace(/[。.]$/u, ''))
  const lead = purpose ? `已按「${title}」生成页面。${purpose}。` : `已按「${title}」生成页面。`
  const sections = (spec.nodes ?? [])
    .filter(node => node.component === 'Section' && node.props?.title)
    .map(node => node.props.title)
    .slice(0, 4)
  const intent = String(spec.intent ?? '').trim()
  const tail = intent
    ? `编排思路：${escapeHtml(intent.length > 90 ? `${intent.slice(0, 90)}…` : intent)}`
    : sections.length
      ? `分${escapeHtml(sections.join('、'))}共 ${sections.length} 个区。`
      : `共 ${spec.nodes?.length ?? 0} 个区块。`
  return [`<p>${lead}</p>`, `<p>${tail}</p>`].join("")
}

