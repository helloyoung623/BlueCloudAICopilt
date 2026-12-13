/**
 * 调研报告的时效性护栏。
 *
 * 问题：用户只说「调研新能源行业现状」时，模型会凭训练数据把旧年份（如 2023）塞进
 * web_search 关键词；系统提示词里的【当前时间】只约束「今天/明天」这类相对词，
 * 管不住「现状/最新」该配哪一年。年份不能写死在代码或提示词里，按当前日期算。
 *
 * 两条规则：
 * 1. 用户点名了年份（「2023 年新能源…」）——关键词原样保留，那是用户要的历史范围；
 *    否则「现状/最新」类检索词里的年份一律换成按当前日期算出的年份，缺年份时补上。
 * 2. 只拿到旧资料 / 无日期资料时，给出明确的时间局限说明，不把旧资料冒充当前现状，
 *    也不补一段凭记忆编出来的「新资料」。
 */

const YEAR_G = /(?<!\d)(?:19|20)\d{2}(?!\d)/g
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/
const CURRENT_WANT = /现状|最新|当前|目前|今年|如今|现在/

/** 当前年份按 Asia/Shanghai 算，和注入给模型【当前时间】的时区一致。 */
export function currentYear(now = new Date()) {
  try {
    return Number(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric',
    }).format(now))
  } catch {
    return now.getFullYear()
  }
}

/**
 * 修正检索关键词里的时间范围。
 * @param {string} query 模型给出的 web_search 关键词
 * @param {string} userText 用户本轮原话（唯一能指定历史年份的地方）
 * @param {Date} now
 */
export function resolveSearchQueryTime(query, userText, now = new Date()) {
  const q = String(query ?? '').trim()
  if (!q) return q
  const user = String(userText ?? '')
  // 用户明确给了历史年份：这是他要的范围，不能替他改。
  if (YEAR.test(user)) return q
  const year = String(currentYear(now))
  if (YEAR.test(q)) return q.replace(YEAR_G, year)
  // 关键词本身没年份时，只有「现状/最新」这类需求才补当前年份；
  // 普通新闻 / 天气 / 计算等查询完全不碰。
  if (CURRENT_WANT.test(user) && CURRENT_WANT.test(q)) return `${q} ${year}`
  return q
}

function publishedYear(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const year = Number(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric',
  }).format(date))
  return Number.isFinite(year) ? year : null
}

/**
 * 本轮报告要不要附一条「时间局限」说明。
 * 只在用户问的是当前现状（无明确年份）且**所有**成功检索到的资料都早于当前年份、
 * 或干脆没标发布时间时才给；只要有一条当年资料就不加，避免误导。
 * @param {{ question?: string, toolLog?: any[], now?: Date }} input
 * @returns {string|null}
 */
export function reportFreshnessNote({ question, toolLog, now = new Date() } = {}) {
  const user = String(question ?? '')
  if (YEAR.test(user) || !CURRENT_WANT.test(user)) return null
  const year = currentYear(now)
  const dates = []
  for (const entry of Array.isArray(toolLog) ? toolLog : []) {
    if (entry?.name !== 'web_search' || !entry.ok) continue
    for (const item of Array.isArray(entry.output?.results) ? entry.output.results : []) {
      dates.push(publishedYear(item?.publishedAt))
    }
  }
  if (!dates.length) return null
  if (!dates.every(value => value === null || value < year)) return null
  if (dates.every(value => value === null)) {
    return `本轮检索到的资料未标注发布时间，无法确认是否属于 ${year} 年的现状；这里只按资料原样列出，不代表当前情况，也没有补充未经检索证实的新资料。`
  }
  return `本轮检索到的资料发布时间早于 ${year} 年，只能反映当时的情况，不能代表当前现状；这里只按资料原样列出，没有补充未经检索证实的新资料。`
}
