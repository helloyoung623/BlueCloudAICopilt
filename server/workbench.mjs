// 工作台结构化产出：把「帮我搭建一个项目管理工作台」落成右侧分栏真的能渲染的结构。
//
// 之前这轮只产出 HTML 正文，右侧分栏是空白占位，用户点了「构建工作台」看到的只有一段文字。
// 现在模型通过 create_workbench 工具交结构（名称/用途/模块/要看的字段），失败时再从正文 HTML 里
// 按 h3 + li 反推，保证分栏永远有东西可画——不依赖弱模型每次都乖乖调工具。

/** create_workbench 工具：结构由模型给，字段名固定，前端直接按模块卡片渲染。 */
export const WORKBENCH_TOOL = {
  type: 'function',
  function: {
    name: 'create_workbench',
    description: [
      '把用户要的工作台（看板 / 仪表盘 / 数据面板）落成右侧预览面板可渲染的结构。',
      '用户要求「搭建 / 构建 / 创建 一个工作台、看板、仪表盘」时必须先调用本工具，再写一两句话说明；',
      '不要把模块和字段再重复罗列进正文，也不要问用户要不要定时更新。',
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
              source: {
                type: 'string',
                description: '数据来源，短标签：连接器 / 项目资料 / 手动录入 / 数据库。不确定就不填',
              },
            },
            required: ['title', 'items'],
          },
        },
      },
      required: ['name', 'purpose', 'modules'],
    },
  },
}

const MAX_MODULES = 6
const MAX_ITEMS = 8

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
    if (!items.length) continue
    const source = cleanText(entry.source, 20)
    modules.push({ title, items, ...(source ? { source } : {}) })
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

/** 工具执行入口：条件不足时返回 created:false（ok:true），让模型追问而不是当成故障。 */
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

/**
 * 工作台轮次的正文收口：细节已经全在右侧面板里，正文只该说清「这是什么、有几块、下一步」。
 * 弱模型爱把每个模块的字段整段复述一遍（正文和面板重复、又长又像清单），
 * 超过一句半时就换成按结构生成的两句话。
 */
export function composeWorkbenchAnswer(doc) {
  const titles = doc.modules.map(module => module.title).filter(Boolean).join('、')
  const purpose = String(doc.purpose ?? '').trim().replace(/[。.]$/u, '')
  const lead = purpose ? `已按「${doc.name}」把工作台搭好：${purpose}。` : `已按「${doc.name}」把工作台搭好。`
  return [
    `<p>${escapeHtml(lead)}</p>`,
    `<p>分为 ${escapeHtml(titles)} ${doc.modules.length} 个模块，右侧面板可以直接看到每个模块要盯的字段；补上数据源后就会显示实时数值。</p>`,
  ].join('')
}

