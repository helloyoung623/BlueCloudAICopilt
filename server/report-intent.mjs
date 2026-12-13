/**
 * 「这一轮要不要出调研报告」的判定层。
 *
 * 为什么不改 intent.mjs 的 mode：资讯（今天有什么新闻）和调研（帮我调研一下…）本来就同属
 * `research` 意图。把「出报告」做成一个新的 mode，会让既有意图测试的断言和既有黄金快照里的
 * intent.mode 全部变化，而这两类问题的差别只是「要不要整理成可下载的报告」，与意图路由无关。
 * 所以这里做成一个正交判定：intent.mode 不变，报告诉求单独判、单独带格式。
 *
 * 三条硬规则（缺一条都不出报告）：
 * 1. 有调研词（调研 / 行业分析 / 竞品调研 / 研究报告 …）；
 * 2. 有请求动作（帮我 / 做一份 / 整理成 / 调研一下 …）；
 * 3. 不是解释型提问（什么是调研 / 如何做调研 / 有哪些方法）。
 * 普通新闻查询、解释概念、分析一段代码都不会命中。
 */

export const REPORT_FORMATS = Object.freeze(['docx', 'pdf', 'md'])
export const DEFAULT_REPORT_FORMAT = 'docx'

const REPORT_NOUN = /(调研|研究报告|调研报告|深度研究|行业分析|行业研究|市场分析|市场研究|竞品分析|竞品调研|趋势分析|分析报告|综述)/
// 「盘点 / 梳理 / 整理」本身太泛（梳理待办、整理会议纪要），必须带行业语境才算调研。
// 中间允许隔一小段（「梳理一下 2026 年新能源车企的现状」），但不能隔着整句话乱配。
const REPORT_SITUATION = /(盘点|梳理|整理|总结)(一下|一份|成|下)?.{0,16}(行业|市场|领域|赛道|现状|格局|趋势)/
const REPORT_ASK = /(帮我|帮忙|麻烦|请|给我|替我|为我|我想|我要|需要|做一份|写一份|出一份|生成一份|整理成|整理一份|调研一下|做一下|研究一下|梳理一下|盘点一下|分析一下)/
// 问方法 / 问定义都不是「要一份报告」。
const REPORT_EXPLAIN = /(什么是|是什么|是什么意思|怎么(做|写|进行|样)|如何(做|写|进行)|为什么|有哪些(方法|类型|步骤|工具|技巧)|介绍一下|科普)/

const WANT_DOCX = /(word|docx|\.doc\b)/
const WANT_PDF = /(pdf)/
const WANT_MD = /(markdown|\bmd\b|\.md\b|标记文本|纯文本)/
const WANT_ALL = /(各一份|各来一份|各给一份|都要|每种格式|所有格式|三种格式|每个格式|全部格式|都来一份|分别给|分别生成)/
const NEGATION_PREFIX = /(不要|不用|别用|无需|不需要|不想要|别给)/

/**
 * 是否命中某个格式的显式要求（会处理「不要 PDF」这类否定说法）。
 * @param {string} text
 * @param {RegExp} pattern
 */
function wantsFormat(text, pattern) {
  const match = pattern.exec(text)
  if (!match) return false
  const before = text.slice(Math.max(0, match.index - 8), match.index)
  return !NEGATION_PREFIX.test(before)
}

/**
 * 解析用户要哪些格式。未指定 → 默认 Word；明确要多种 → 每种各一份。
 * @param {string} text 用户原话
 * @returns {string[]} 去重后按 REPORT_FORMATS 顺序排列
 */
export function parseReportFormats(text) {
  const raw = String(text ?? '').toLowerCase()
  const explicit = []
  if (wantsFormat(raw, WANT_DOCX)) explicit.push('docx')
  if (wantsFormat(raw, WANT_PDF)) explicit.push('pdf')
  if (wantsFormat(raw, WANT_MD)) explicit.push('md')
  if (explicit.length) return REPORT_FORMATS.filter(format => explicit.includes(format))
  if (WANT_ALL.test(raw)) return [...REPORT_FORMATS]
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
  if (REPORT_EXPLAIN.test(raw)) return { wants: false, formats: [], reason: 'explanatory' }
  if (!REPORT_ASK.test(raw)) return { wants: false, formats: [], reason: 'no-request' }
  return { wants: true, formats: parseReportFormats(raw), reason: 'report:request' }
}
