import { requirementGoals } from './requirements-evidence.mjs'
import { industryGoals } from './industry-evidence.mjs'
import { marketGoals } from './market-evidence.mjs'
import { comparisonGoals } from './finance-comparison-plan.mjs'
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
export const REPORT_FORMAT_LABELS = Object.freeze({ docx: 'Word', pdf: 'PDF', md: 'Markdown' })

const NOUN_SRC = '(调研|研究报告|调研报告|深度研究|行业分析|行业研究|市场分析|市场研究|竞品分析|竞品调研|趋势分析|分析报告|综述)'
const REPORT_NOUN = new RegExp(NOUN_SRC)
// 「盘点 / 梳理 / 整理」本身太泛（梳理待办、整理会议纪要），必须带行业语境才算调研。
// 中间允许隔一小段（「梳理一下 2026 年新能源车企的现状」），但不能隔着整句话乱配。
const REPORT_SITUATION = /(盘点|梳理|整理|总结)(一下|一份|成|下)?.{0,16}(行业|市场|领域|赛道|现状|格局|趋势)/
const REPORT_ASK = /(帮我|帮忙|麻烦|请|给我|替我|为我|我想|我要|需要|做一份|写一份|出一份|生成一份|整理成|整理一份|调研一下|做一下|研究一下|梳理一下|盘点一下|分析一下)/
// 以「调研 / 研究 / 分析」开头的祈使句（「调研新能源行业现状」），后面必须真的带内容。
// 口语常先问时事，末尾才明确要产出报告。必须同时有当前时事语境和独立的交付动作，
// 不把普通新闻查询、问写作方法或明确不要报告的请求升级成报告。
const NEWS_REPORT_TOPIC = /(今天|今日|最近|近期|最新|这两天|本周|这周|本月).{0,30}(新闻|资讯|要闻|头条|大事|大事件|重大事件)/
const NEWS_REPORT_DELIVERABLE = /(?:形成|整理成|生成|输出|导出|做成|写成|撰写|写|做)(?:一份|一个|一篇)?\s*(?:Word|docx|PDF|Markdown|md)?\s*(?:调研|研究|分析)?报告/i
const NEWS_REPORT_NEGATIVE = /(?:不要|不用|无需|不需要|别|不必|不想要).{0,12}(?:报告|形成|生成|输出|整理成)/
const NEWS_REPORT_META = /(怎么|如何|怎样).{0,16}(?:形成|整理|生成|输出|写|做|撰写).{0,12}报告|报告.{0,8}(?:怎么写|如何写|应该怎么做)/
function hasOralNewsReport(raw) {
  return NEWS_REPORT_TOPIC.test(raw) && NEWS_REPORT_DELIVERABLE.test(raw)
    && !NEWS_REPORT_NEGATIVE.test(raw) && !NEWS_REPORT_META.test(raw)
}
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
 *
 * 但默认 Word 只在**用户没有排除 Word** 时成立：只说了「不要 Word」又没说换成哪种，
 * 三种里还剩两种可能，这时不能替用户挑一种，返回 needs-choice 让上层去问。
 * 只剩一种时不算猜（没有第二种可选），直接用剩下那一种；三种全排除则同样要问。
 *
 * @param {string} text 用户原话
 * @returns {{ formats: string[], choice: 'explicit'|'all'|'default'|'only-remaining'|'needs-choice', excluded: string[], candidates: string[] }}
 */
export function resolveReportFormats(text) {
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

  const excludedList = REPORT_FORMATS.filter(format => excluded.has(format))
  // 点名了格式就以点名的为准：「PDF 和 Word 各一份」是这两种，不是三种；
  // 「各一份」只在**没点名任何格式**时才表示「所有格式」。
  if (wanted.size) {
    const picked = [...wanted].filter(format => !excluded.has(format))
    if (picked.length) {
      return { formats: REPORT_FORMATS.filter(format => picked.includes(format)), choice: 'explicit', excluded: excludedList, candidates: [] }
    }
  }
  if (wantsAll) {
    const all = REPORT_FORMATS.filter(format => !excluded.has(format))
    if (all.length) return { formats: all, choice: 'all', excluded: excludedList, candidates: [] }
  }
  const remaining = REPORT_FORMATS.filter(format => !excluded.has(format))
  // 默认 Word 仍然可用（用户只排除了别的格式）时，才轮到「未指定 → Word」。
  if (!excluded.has(DEFAULT_REPORT_FORMAT)) {
    return { formats: [DEFAULT_REPORT_FORMAT], choice: 'default', excluded: excludedList, candidates: [] }
  }
  if (remaining.length === 1) {
    return { formats: remaining, choice: 'only-remaining', excluded: excludedList, candidates: [] }
  }
  // 排除了默认格式、又没指定替代：不猜，交给上层问用户。
  return { formats: [], choice: 'needs-choice', excluded: excludedList, candidates: remaining }
}

/** 只取格式列表（保持旧接口）。needs-choice 时返回空数组 —— 必须问过用户才能定。 */
export function parseReportFormats(text) {
  return resolveReportFormats(text).formats
}

/**
 * 这一轮是不是「要一份真实调研报告」。
 * @param {string} text 用户这一轮的原话
 * @returns {{ wants: boolean, formats: string[], formatChoice: string, formatCandidates: string[], reason: string }}
 */
export function detectReportRequest(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { wants: false, formats: [], formatChoice: 'none', formatCandidates: [], reason: 'empty' }

  const oralNewsReport = hasOralNewsReport(raw)
  const comparisonReport = /报告[。！？?]*$/.test(raw) && Boolean(comparisonGoals(raw) || marketGoals(raw) || industryGoals(raw) || requirementGoals(raw))
  const hasNoun = comparisonReport || REPORT_NOUN.test(raw) || REPORT_SITUATION.test(raw) || oralNewsReport
  if (!hasNoun) return { wants: false, formats: [], formatChoice: 'none', formatCandidates: [], reason: 'no-research-word' }
  if (REPORT_CONCEPT.some(pattern => pattern.test(raw))) return { wants: false, formats: [], formatChoice: 'none', formatCandidates: [], reason: 'concept-or-method' }
  if (!REPORT_ASK.test(raw) && !REPORT_ASK_LEAD.test(raw) && !oralNewsReport && !comparisonReport) return { wants: false, formats: [], formatChoice: 'none', formatCandidates: [], reason: 'no-request' }
  const format = resolveReportFormats(raw)
  return {
    wants: true,
    formats: format.formats,
    formatChoice: format.choice,
    formatCandidates: format.candidates,
    excludedFormats: format.excluded,
    reason: 'report:request',
  }
}

// 只回了一个格式名的追问（「用 PDF」「Markdown 就行」）：不单独构成调研请求，
// 但接着上一轮「只排除了 Word、还没定格式」的问题回答时，应该按这一种格式继续。
const BARE_FORMAT_ANSWER = /^(?:那|就|请|帮我|麻烦)?\s*(?:用|要|需要|输出|导出|给|来|改成|换成)?\s*(pdf|word|docx|markdown|md)\s*(?:格式|版|文件)?\s*(?:吧|就行|即可|可以|谢谢)?\s*[。.!！]?$/

/**
 * 用户对「要 PDF 还是 Markdown」的回答。
 * 只在**上一条用户消息**确实是「排除了默认格式、还没定替代格式」的调研请求时才接管，
 * 免得把普通对话里的「用 PDF」误当成调研。
 *
 * 两种情况都接管：
 * - 上一轮只排除了 Word（候选是 PDF / Markdown）：用户在这两个里选，照旧；
 * - 上一轮把三种都排除了（候选为空，我们问的是「要哪一种」）：用户点名任何一种都算
 *   对排除条件的更正，不能再回 null。
 * 只排除 Word 时若回到被排除的 Word，视为没答到问题上，仍不接管。
 *
 * @param {{ role: string, content: string }[]} messages 含本轮在内的完整对话
 * @param {string} text 本轮用户原话
 * @returns {{ question: string, format: string, index: number } | null}
 */
export function resolveFormatAnswer(messages, text) {
  const answer = BARE_FORMAT_ANSWER.exec(String(text ?? '').trim().toLowerCase())
  if (!answer || !Array.isArray(messages) || messages.length < 2) return null
  const format = { pdf: 'pdf', word: 'docx', docx: 'docx', markdown: 'md', md: 'md' }[answer[1]]
  if (!format) return null
  // 只认紧邻的上一条用户消息（中间隔着助手那句提问）。
  let index = -1
  for (let i = messages.length - 2; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user' && String(messages[i]?.content ?? '').trim()) { index = i; break }
  }
  if (index < 0) return null
  const prior = messages[index].content
  const request = detectReportRequest(prior)
  if (!request.wants || request.formatChoice !== 'needs-choice') return null
  const candidates = request.formatCandidates ?? []
  const allExcluded = candidates.length === 0
  if (!allExcluded && (request.excludedFormats ?? []).includes(format)) return null
  return { question: prior, format, index }
}

/**
 * 本轮的报告状态：主题（原话）+ 格式结论，两者分开。
 *
 * 格式追问的回答是对**格式**的更正，不是重新描述需求：以前把「用 PDF」拼回原话、
 * 又删掉原话里的格式小句，结果一是原话整句被删（「帮我调研新能源但不要Word、PDF和Markdown」
 * 是一个整句，删完整句就没了主题，下一轮又去问格式），二是「重点分析价格趋势」这类
 * 额外要求跟着被删掉。现在只更新格式状态，原话逐字保留：标题、报告提示词、
 * 检索用的主题都还是用户原来那句。
 *
 * @param {string} text 本轮用户原话
 * @param {{ role: string, content: string }[]} [messages] 含本轮在内的完整对话
 * @returns {{
 *   question: string, wants: boolean, formats: string[],
 *   formatSource: string, needsFormatChoice: boolean,
 *   excludedFormats: string[], formatCandidates: string[],
 *   answer: { question: string, format: string, index: number } | null,
 * }}
 */
export function resolveReportPlan(text, messages = []) {
  const raw = String(text ?? '').trim()
  const answer = resolveFormatAnswer(messages, raw)
  const question = answer ? answer.question : raw
  const request = detectReportRequest(question)
  const formats = answer
    ? (request.wants ? [answer.format] : [])
    : request.formats
  return {
    question,
    wants: request.wants,
    formats,
    formatSource: answer ? 'answer' : request.formatChoice,
    // 只有「还没回答过格式」时才需要追问；用户已经点名一种就照他说的做。
    needsFormatChoice: Boolean(request.wants && !answer && request.formatChoice === 'needs-choice'),
    excludedFormats: request.excludedFormats ?? [],
    formatCandidates: request.formatCandidates ?? [],
    answer,
  }
}

/**
 * 去掉原话里**格式说明那一段**（「不要 Word、PDF 和 Markdown」「用 PDF 导出」），
 * 只留主题与要求。用于给模型/标题做展示副本；**不改动报告状态里的原话**。
 * 注意：删的是格式片段，不是整句 —— 「帮我调研新能源但不要Word、PDF和Markdown」这种
 * 没有逗号的整句，删整句会把主题一起删掉。
 *
 * @param {string} text 用户原话
 * @returns {string} 去掉格式片段后的说法（删空了就返回原话）
 */
export function stripFormatMentions(text) {
  const raw = String(text ?? '')
  const cleaned = raw
    .replace(/[，,；;]?\s*(?:不要|不用|不需要|无需|别用|除了)[^，,。；;！!？?]*?(?:word|docx|pdf|markdown|md|格式)[^，,。；;！!？?]*/giu, '')
    .replace(/[，,；;]?\s*(?:用|要|需要|输出|导出|改成|换成)\s*(?:word|docx|pdf|markdown|md)\s*(?:格式|版|文件)?/giu, '')
    .replace(/[但而并且]\s*(?=[，,。；;！!？?\s]|$)/u, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;：:\s]+|[，,；;：:\s]+$/gu, '')
    .trim()
  return cleaned || raw.trim()
}

/**
 * 格式更正轮的接续说明：用户那句「用 PDF」本身没有主题，模型容易只回一句「好的」。
 * 这里附上原话的**主题副本**（只去掉旧格式要求，主题与额外要求都在），明确
 * 「主题与要求仍按这条，这次只要 PDF」——是**追加**说明，不替换、不删改用户原话。
 *
 * @param {string} question 原始调研请求
 * @param {string} format 本轮格式
 * @returns {string}
 */
export function formatAnswerHint(question, format) {
  const label = REPORT_FORMAT_LABELS[format] ?? format
  // 展示副本去掉旧格式要求：把「不要…PDF…」原样抄给模型，它会以为 PDF 又被排除了。
  // 报告状态里的 question 仍是原话，这里只影响给模型看的这句说明。
  const topic = stripFormatMentions(question)
  return `（系统提示：用户刚才说「用 ${label}」，这是对更早那条调研请求「${topic}」的格式更正：主题与要求仍以那条原话为准，这次只输出 ${label} 格式。请照常检索资料并整理成报告，不要只回一句「好的」。）`
}
