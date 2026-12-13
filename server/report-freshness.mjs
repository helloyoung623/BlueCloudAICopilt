/**
 * 调研报告的时效性护栏。
 *
 * 用户只说「调研新能源行业现状」时，模型会凭训练数据把旧年份（2023）塞进 web_search
 * 关键词。但**不能反过来把所有搜索词里的四位数字都当成错误**：历史问题、过去三年的
 * 时间范围、用户点名的年份都必须原样保留。年份一律按 Asia/Shanghai 当前日期算，
 * 不硬编码在代码或提示词里。
 *
 * 收窄后的改写规则：
 * 1. 用户点名了年份：只有当「用户只给一个年份、检索词也只有一个不同年份」时，
 *    把检索词的年份纠正成用户指定的那一个；其余情况原样保留（用户给的是时间范围）。
 * 2. 用户说的是历史问题 / 时间范围（过去、近年、年以来、历史…）：一律不改。
 * 3. 只有「确实需要当前资料」的调研（现状 / 最新 / 当前…）才动检索词；
 *    且只有检索词里恰好一个年份时才改成当前年，多个年份视为时间范围原样保留。
 *
 * 时效说明只按**真正进入报告的来源**计算：旧日期与无日期分别说明，
 * 没进报告的资料（被去重 / 上限截掉）不能消除提示，也不补未经检索证实的新资料。
 */

const YEAR_G = /(?<!\d)(?:19|20)\d{2}(?!\d)/g
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/
const CURRENT_WANT = /现状|最新|当前|目前|今年|如今|现在/
// 「过去 / 近三年 / 近年来 / 历史 / 往年 / 2020-2023 / 从 2020 到 2023」都是时间范围，
// 不是「拿旧年份冒充现状」——这类问题里的年份必须留着。
const HISTORICAL_RANGE = /过去|近年|最近|历年|历史|往年|年前|以来|至今|\d+\s*年(?:前|间|代)|(?:\d{4}\s*[-—~至到]\s*\d{4})|(?:从|自)\s*\d{4}/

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
 * 修正检索关键词里的时间范围。只处理「确实需要当前资料的调研」里那一个别年份。
 * @param {string} query 模型给出的 web_search 关键词
 * @param {string} userText 用户本轮原话（唯一能指定历史范围的地方）
 * @param {Date} now
 */
export function resolveSearchQueryTime(query, userText, now = new Date()) {
  const q = String(query ?? '').trim()
  if (!q) return q
  const user = String(userText ?? '')
  const userYears = user.match(YEAR_G) ?? []
  const queryYears = q.match(YEAR_G) ?? []

  // 1. 用户点名年份：单个年份与检索词不一致时纠正；范围 / 多年份一律保留。
  if (userYears.length) {
    if (userYears.length === 1 && queryYears.length === 1 && userYears[0] !== queryYears[0]) {
      return q.replace(YEAR_G, userYears[0])
    }
    return q
  }
  // 2. 历史问题 / 时间范围：不动。
  if (HISTORICAL_RANGE.test(user)) return q
  // 3. 非「现状 / 最新」的普通问题：不动。
  if (!CURRENT_WANT.test(user)) return q
  // 多个年份是一段时间范围，不是冒充现状的单个旧年份：不动。
  if (queryYears.length > 1) return q
  const year = String(currentYear(now))
  if (queryYears.length === 1) return queryYears[0] === year ? q : q.replace(YEAR_G, year)
  // 关键词本身带「现状 / 最新」却没年份：补上当前年份；中性关键词不擅自加。
  if (CURRENT_WANT.test(q)) return `${q} ${year}`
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
 * 报告要附的时间局限说明，只看**进入报告的来源**（index.mjs 传入 collectReportSources 的结果）。
 * 只有用户问当前现状（无明确年份）时才给；只要有一条当年资料就不加，避免误导。
 * 旧日期与无日期混合时分别说明，不断言全部是旧资料。
 * @param {{ question?: string, sources?: any[], now?: Date }} input
 * @returns {string[]}
 */
export function reportFreshnessNote({ question, sources, now = new Date() } = {}) {
  const user = String(question ?? '')
  if (YEAR.test(user) || !CURRENT_WANT.test(user)) return []
  const year = currentYear(now)
  const dates = (Array.isArray(sources) ? sources : []).map(source => publishedYear(source?.publishedAt))
  if (!dates.length) return []
  if (!dates.every(value => value === null || value < year)) return []
  const notes = []
  if (dates.some(value => value !== null)) {
    notes.push(`本轮进入报告的部分资料发布时间早于 ${year} 年，只能反映当时的情况，不能代表当前现状；这里只按资料原样列出，没有补充未经检索证实的新资料。`)
  }
  if (dates.some(value => value === null)) {
    notes.push(`本轮进入报告的部分资料未标注发布时间，无法确认是否属于 ${year} 年的现状；这里只按资料原样列出，不把旧资料冒充当前情况，也没有补充未经检索证实的新资料。`)
  }
  return notes
}
