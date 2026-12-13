/**
 * 「这一轮要不要出调研报告」的判定层，以及报告格式的解析。
 *
 * 为什么不改 intent.mjs 的 mode：资讯（今天有什么新闻）和调研（帮我调研一下…）本来就同属
 * `research` 意图。把「出报告」做成一个新的 mode，会让既有意图测试的断言和既有黄金快照里的
 * intent.mode 全部变化，而这两类问题的差别只是「要不要整理成可下载的报告」，与意图路由无关。
 * 所以这里做成一个正交判定：intent.mode 不变，报告诉求单独判、单独带格式。
 *
 * 三条硬规则（缺一条都不出报告）：
 * 1. 有调研词（调研 / 行业分析 / 竞品调研 / 研究报告 …），或是「盘点/梳理 + 行业/现状」；
 * 2. 有请求动作（帮我 / 做一份 / 整理成 / 调研一下 …，或以「调研 XX」开头的祈使句）；
 * 3. 不是问概念或问方法（什么是调研 / 如何做调研 / 调研报告怎么写）。
 * 「为什么」不算解释型：调研「为什么涨价」本身就是常见的调研问题。
 *
 * 普通新闻查询、解释概念、分析一段代码、普通聊天都不会命中。
 */

export const REPORT_FORMATS = Object.freeze(['docx', 'pdf', 'md'])
export const DEFAULT_REPORT_FORMAT = 'docx'

const NOUN_SRC = '(调研|研究报告|调研报告|深度研究|行业分析|行业研究|市场分析|市场研究|竞品分析|竞品调研|趋势分析|分析报告|综述)'
const REPORT_NOUN = new RegExp(NOUN_SRC)
// 「盘点 / 梳理 / 整理」本身太泛（梳理待办、整理会议纪要），必须带行业语境才算调研。
// 中间允许隔一小段（「梳理一下 2026 年新能源车企的现状」），但不能隔着整句话乱配。
const REPORT_SITUATION = /(盘点|梳理|整理|总结)(一下|一份|成|下)?.{0,16}(行业|市场|领域|赛道|现状|格局|趋势)/
const REPORT_ASK = /(帮我|帮忙|麻烦|请|给我|替我|为我|我想|我要|需要|做一份|写一份|出一份|生成一份|整理成|整理一份|调研一下|做一下|研究一下|梳理一下|盘点一下|分析一下)/
// 以「调研 / 研究 / 分析」开头的祈使句（「调研新能源行业现状」），后面必须真的带内容。
const REPORT_ASK_LEAD = /^\s*(?:请|麻烦|帮我|帮忙|给我)?\s*(?:调研|研究|分析|梳理|盘点|整理)(?!报告)(?:一下|下|一份|成|下)?[\s，,：:的]*[^\s，,。；;！!？?]{2,}/u

// 问定义 / 问方法的都不是「要一份报告」。注意：**不含**「为什么」——
// 「调研一下为什么新能源车涨价」「帮我调研…为什么价格上涨」是正常的调研请求。
const REPORT_CONCEPT = [
  new RegExp(`(什么是|是什么|是什么意思|啥是|定义|含义).{0,12}${NOUN_SRC}`),
  new RegExp(`${NOUN_SRC}.{0,8}(是什么|怎么写|如何写|怎么做|如何做|有什么用|有什么方法)`),
  /(如何|怎么|怎样)(做|写|进行|开展|搞).{0,6}(调研|研究|报告)/,
  /(调研|研究|报告).{0,8}有哪些(方法|步骤|技巧|工具|类型|注意事项)/,
  /(解释|讲一下|讲讲|说明一下|介绍一下|科普).{0,10}(什么是|为何|为什么|怎么|如何)/,
]

const WANT = {
  docx: /(word|docx|\.doc\b)/,
  pdf: /(pdf|\.pdf\b)/,
  md: /(markdown|\bmd\b|\.md\b|标记文本|纯文本)/,
}
// 「各一份 / 每种都要」是「所有格式」，但仍然要排除用户明确不要的。
const WANT_ALL = /(各一份|各来一份|各给一份|都要|每种格式|所有格式|三种格式|每个格式|全部格式|都来一份|分别给|分别生成|其他格式|其余格式)/
const NEGATION = /(不要|不用|别用|无需|不需要|不想要|别给|除了)/

/**
 * 逐小句解析格式：否定只作用于**本小句**，不会误伤后面的肯定要求。
 * 例：「不要PDF，Word和Markdown」→ PDF 排除，后一小句的 Word / Markdown 照常要。
 * 「不要PDF，其他格式都要」→ 其他格式都要 = 全部减去 PDF。
 * 不认识的说法不猜，按「没指定」处理（默认 Word）。
 * @param {string} text 用户原话
 * @returns {string[]} 按 REPORT_FORMATS 顺序去重
 */
export function parseReportFormats(text) {
  const raw = String(text ?? '').toLowerCase()
  const excluded = new Set()
  const wanted = new Set()
  let wantsAll = false

  for (const clause of raw.split(/[，,。；;！!？?\n]+/).filter(Boolean)) {
    if (WANT_ALL.test(clause)) wantsAll = true
    const negativeAt = clause.search(NEGATION)
    const positivePart = negativeAt >= 0 ? clause.slice(0, negativeAt) : clause
    const negativePart = negativeAt >= 0 ? clause.slice(negativeAt) : ''
    for (const [format, pattern] of Object.entries(WANT)) {
      if (pattern.test(positivePart)) wanted.add(format)
      if (negativePart && pattern.test(negativePart)) excluded.add(format)
    }
    // 「PDF 不要」这种后置否定（用户口语），只在本小句里生效。
    if (/(pdf|word|markdown|md)[^，,。；;]{0,4}(不要|不需要|不用)/.test(clause)) {
      for (const [format, pattern] of Object.entries(WANT)) {
        if (pattern.test(clause)) excluded.add(format)
      }
    }
  }

  // 点名了格式就以点名的为准：「PDF 和 Word 各一份」是这两种，不是三种；
  // 「各一份」只在**没点名任何格式**时才表示「所有格式」。
  if (wanted.size) {
    const picked = [...wanted].filter(format => !excluded.has(format))
    if (picked.length) return REPORT_FORMATS.filter(format => picked.includes(format))
  }
  if (wantsAll) return REPORT_FORMATS.filter(format => !excluded.has(format))
  return [DEFAULT_REPORT_FORMAT]
}

/**
 * 这一轮是不是「要一份真实调研报告」。
 * @param {string} text 用户这一轮的原话
 * @returns {{ wants: boolean, formats: string[], reason: string }}
 */
export function detectReportRequest(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { wants: false, formats: [], reason: 'empty' }

  const hasNoun = REPORT_NOUN.test(raw) || REPORT_SITUATION.test(raw)
  if (!hasNoun) return { wants: false, formats: [], reason: 'no-research-word' }
  if (REPORT_CONCEPT.some(pattern => pattern.test(raw))) return { wants: false, formats: [], reason: 'concept-or-method' }
  if (!REPORT_ASK.test(raw) && !REPORT_ASK_LEAD.test(raw)) return { wants: false, formats: [], reason: 'no-request' }
  return { wants: true, formats: parseReportFormats(raw), reason: 'report:request' }
}
