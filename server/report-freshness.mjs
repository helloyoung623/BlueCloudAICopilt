/**
 * 调研报告的时效性护栏。
 *
 * 用户只说「调研新能源行业现状」时，模型会凭训练数据把旧年份（2023）塞进 web_search
 * 关键词。但**不能反过来把所有搜索词里的四位数字都当成错误**：历史问题、过去三年的
 * 时间范围、用户点名的年份、以及「发展史 / 历史及现状」里的历史检索都必须原样保留。
 * 年份一律按 Asia/Shanghai 当前日期算，不硬编码在代码或提示词里。
 *
 * 收窄后的改写规则：
 * 1. 用户点名了单个年份：检索词里有一个不同年份就纠正；检索词没写年份就补上用户那一年；
 *    检索词里是多个年份（时间范围）则原样保留。
 * 2. 历史问题 / 时间范围 / 历史检索关键词（含「发展史及现状」里的历史那条检索）：一律不改。
 * 3. 只有「确实需要当前资料」的调研（现状 / 最新 / 当前…）才动检索词；
 *    且只有检索词里恰好一个年份时才改成当前年，多个年份视为时间范围原样保留。
 *
 * 时效说明只按**真正进入报告的来源**计算：旧日期与无日期分别说明，
 * 没进报告的资料（被去重 / 上限截掉）不能消除提示，也不补未经检索证实的新资料。
 * 当年来源不能消除其他来源的提示；发布时间只说明资料何时发布，不等于内容已核实。
 */

const YEAR_G = /(?<!\d)(?:19|20)\d{2}(?!\d)/g
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/
const CURRENT_WANT = /现状|最新|当前|目前|今年|如今|现在/
// 「过去 / 近三年 / 近年来 / 历史 / 往年 / 2020-2023 / 从 2020 到 2023」都是时间范围，
// 不是「拿旧年份冒充现状」——这类问题里的年份必须留着。
const HISTORICAL_RANGE = /过去|近年|最近|历年|历史|往年|年前|以来|至今|\d+\s*年(?:前|间|代)|(?:\d{4}\s*[-—~至到]\s*\d{4})|(?:从|自)\s*\d{4}/
// 历史检索关键词本身也能说明意图：「发展史 2018」即便出现在「发展史及现状」这种
// 混合问法里，也不能被当成「现状」检索而改成当前年。
const HISTORY_TOPIC = /历史|发展史|发展历程|演变|沿革|大事记|回顾|过去|近年|往年|年间/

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

  // 1. 用户点名单个年份：检索词里一个不同年份就纠正；没写年份就补上用户那一年；
  //    用户给的是范围 / 检索词里是多个年份时一律保留，不擅自选一个。
  if (userYears.length === 1) {
    if (queryYears.length === 0) return `${q} ${userYears[0]}`
    if (queryYears.length === 1 && userYears[0] !== queryYears[0]) {
      return q.replace(YEAR_G, userYears[0])
    }
    return q
  }
  if (userYears.length > 1) return q
  // 2. 历史问题 / 时间范围：不动。
  if (HISTORICAL_RANGE.test(user)) return q
  // 「发展史及现状」这类混合问法：历史检索关键词（发展史 2018…）按其关键词原样保留，
  // 而同一轮里纯现状的检索仍按当前年纠正 —— 靠检索词自身区分，不靠用户整句话。
  if (HISTORY_TOPIC.test(q)) return q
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
 * 只有用户问当前现状（无明确年份）时才给。旧日期与无日期分别说明：
 * 有旧资料就说旧资料的局限，有无日期资料就说无法确认时效，二者互不掩盖；
 * 即便同一批来源里还有当年资料，也不能消除其他来源的提示。
 * 发布时间只说明资料何时发布，不等于内容已核实。
 * @param {{ question?: string, sources?: any[], now?: Date }} input
 * @returns {string[]}
 */
export function reportFreshnessNote({ question, sources, now = new Date() } = {}) {
  const user = String(question ?? '')
  if (YEAR.test(user) || !CURRENT_WANT.test(user)) return []
  const year = currentYear(now)
  const dates = (Array.isArray(sources) ? sources : []).map(source => publishedYear(source?.publishedAt))
  if (!dates.length) return []
  const notes = []
  if (dates.some(value => value !== null && value < year)) {
    notes.push(`本轮进入报告的部分资料发布时间早于 ${year} 年，只能反映当时的情况，不能代表当前现状；资料标注的发布时间不等于内容已经核实；这里只按资料原样列出，没有补充未经检索证实的新资料。`)
  }
  if (dates.some(value => value === null)) {
    notes.push(`本轮进入报告的部分资料未标注发布时间，无法确认是否属于 ${year} 年的现状；发布时间不等于内容已经核实；这里只按资料原样列出，不把旧资料冒充当前情况，也没有补充未经检索证实的新资料。`)
  }
  return notes
}
