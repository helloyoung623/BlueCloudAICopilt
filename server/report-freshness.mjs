/**
 * 调研报告的时效性护栏。
 *
 * 用户只说「调研新能源行业现状」时，模型会凭训练数据把旧年份（2023）塞进 web_search
 * 关键词。但**不能反过来把所有搜索词里的四位数字都当成错误**：历史问题、过去三年的
 * 时间范围、用户点名的年份、以及「发展史 / 历史及现状」里的历史检索都必须原样保留。
 * 年份一律按 Asia/Shanghai 当前日期算，不硬编码在代码或提示词里。
 *
 * 收窄后的改写规则（先判断用户这句话到底是不是「只问某一年」）：
 * 1. **只问某一年**（一个**不同**的年份，且没有范围 / 历史主题 / 另起一句问现在）：
 *    检索词里有一个不同年份就纠正；检索词没写年份就补上用户那一年；
 *    检索词里是多个年份（时间范围）则原样保留。
 *    「2023 年…2023 年这一年」把同一年说了两次，仍是只问那一年 —— 不能按「两个年份」放过。
 * 2. 「2023 年以来 / 过去三年 / 2020 到 2023」「发展史 / 沿革 / 回顾」
 *    「2023 年政策对当前市场的影响」这类混合问法：**一个四位年份不足以判断每条检索
 *    该用哪一年**，所以一条检索词都不改写 —— 宁可保留模型给的关键词，也不擅自破坏。
 * 3. 只有用户没写年份、且确实需要当前资料（现状 / 最新 / 当前…）的调研才动检索词；
 *    且只有检索词里恰好一个年份时才改成当前年，多个年份视为时间范围原样保留。
 *
 * 时效说明只按**真正进入报告的来源**计算：旧日期与无日期分别说明，
 * 没进报告的资料（被去重 / 上限截掉）不能消除提示，也不补未经检索证实的新资料。
 * 当年来源不能消除其他来源的提示；发布时间只说明资料何时发布，不等于内容已核实。
 *
 * 同一句里既有历史年份又有另起一句的当前情况（「2023 年政策对当前市场的影响」）时，
 * 现状那部分仍要提示旧资料 / 无日期资料的局限；只问某一年的问题不提示（旧资料是应该的）。
 */

const YEAR_G = /(?<!\d)(?:19|20)\d{2}(?!\d)/g
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/
const CURRENT_WANT = /现状|最新|当前|目前|今年|如今|现在/
// 「过去 / 近三年 / 近年来 / 历史 / 往年 / 2023 年以来 / 2023 年起 / 2020-2023 / 从 2020 到 2023」
// 都是时间范围，不是「拿旧年份冒充现状」——这类问题里的年份必须留着。
// 注意「起 / 开始」必须紧跟四位年份，避免「一起 / 引起 / 说起」这类日常用词把范围误判大。
const HISTORICAL_RANGE = /过去|近年|最近|历年|历史|往年|年前|以来|至今|迄今|\d{4}\s*年\s*(?:起|开始|之后|以后)|\d+\s*年(?:前|间|代)|(?:\d{4}\s*[-—~至到]\s*\d{4})|(?:从|自)\s*\d{4}/
// 历史检索关键词本身也能说明意图：「发展史 2018」即便出现在「发展史及现状」这种
// 混合问法里，也不能被当成「现状」检索而改成当前年。
const HISTORY_TOPIC = /历史|发展史|发展历程|演变|沿革|大事记|回顾|过去|近年|往年|年间/
// 小句切分：标点，以及「对 / 与 / 和 / 及 / 跟」这类连接词（「2023 年政策对当前市场的影响」
// 是两个诉求：历史政策 + 当前市场）。切得碎只会让判断更保守，不会擅自改写检索词。
const CLAUSE_SPLIT = /[，,。；;、！!？?\n]|以及|(?:对|与|和|及|跟)(?=[^，,。；;、！!？?\n]{2,})/u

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

/** 「当前 / 现状」是不是出现在**不带年份**的另一小句里 —— 这句同时问了现在。 */
function asksCurrentInOwnClause(user) {
  return String(user ?? '')
    .split(CLAUSE_SPLIT)
    .some(clause => clause.trim() && CURRENT_WANT.test(clause) && !YEAR.test(clause))
}

/**
 * 用户这句话的年份范围。**不靠「出现了四位数字」就认定只问那一年。**
 * - `none`：没写年份
 * - `single`：只问那一年（可以补年份 / 纠正模型写错的年份）
 * - `range`：多个**不同**年份，或「从某年开始 / 长期以来」这类范围
 * - `history`：历史主题（发展史 / 沿革 / 回顾…），年份属于历史背景
 * - `mixed`：写了一个年份，但另起一句问了当前情况
 *
 * 同一年说了两遍（「2023 年…2023 年这一年」）仍然只有一个不同年份：那是强调，
 * 不是时间范围 —— 按范围处理就会把模型写错的 2024 原样放过。
 * @param {string} userText
 * @returns {{ kind: 'none'|'single'|'range'|'history'|'mixed', years: string[], currentToo: boolean }}
 */
export function classifyYearScope(userText = '') {
  const user = String(userText ?? '')
  const years = [...new Set(user.match(YEAR_G) ?? [])]
  const currentToo = asksCurrentInOwnClause(user)
  if (!years.length) return { kind: 'none', years, currentToo }
  if (years.length > 1) return { kind: 'range', years, currentToo }
  if (HISTORICAL_RANGE.test(user)) return { kind: 'range', years, currentToo }
  if (HISTORY_TOPIC.test(user)) return { kind: 'history', years, currentToo }
  if (currentToo) return { kind: 'mixed', years, currentToo }
  return { kind: 'single', years, currentToo }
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
  const scope = classifyYearScope(user)
  const queryYears = q.match(YEAR_G) ?? []

  // 1. 只问某一年：检索词没写年份就补上用户那一年；只有写了一个别的年份才纠正。
  //    检索词里是多个年份（时间范围）时原样保留，不擅自选一个。
  if (scope.kind === 'single') {
    if (queryYears.length === 0) return `${q} ${scope.years[0]}`
    if (queryYears.length === 1 && scope.years[0] !== queryYears[0]) {
      return q.replace(YEAR_G, scope.years[0])
    }
    return q
  }
  // 2. 从某年开始 / 时间范围 / 历史主题 / 历史与当前混合：一条检索词都不改写。
  //    这类问法里同一个四位年份可能只属于其中一条检索（发展史的 2018、政策那条的 2023），
  //    按整句话统一替换就会毁掉检索词，所以宁可原样发出。
  if (scope.kind !== 'none') return q
  // 3. 用户没写年份：普通历史问题 / 时间范围不动。
  if (HISTORICAL_RANGE.test(user)) return q
  // 「发展史及现状」这类混合问法：历史检索关键词（发展史 2018…）按其关键词原样保留，
  // 而同一轮里纯现状的检索仍按当前年纠正 —— 靠检索词自身区分，不靠用户整句话。
  if (HISTORY_TOPIC.test(q)) return q
  // 4. 非「现状 / 最新」的普通问题：不动。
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
 *
 * 只在「这一轮确实在问现在」时给：
 * ・用户没写年份、问的是现状 / 最新 → 给（和以前一致）；
 * ・写了一个年份、另起一句还问了当前情况（「2023 年政策对当前市场的影响」）→ 给；
 * ・从某年开始但另起一句也问了现状（「2023 年以来的趋势和当前现状」）→ 给：
 *   「以来」只说明起点，问题里仍然要现在的情况，旧资料 / 无日期资料一样不能冒充现状；
 * ・只问某一年、问的是时间范围或历史本身 → 不给：那种问题拿到的旧资料是应该的，
 *   说「不能代表当前现状」反而是误导。
 *
 * 旧日期与无日期分别说明：有旧资料就说旧资料的局限，有无日期资料就说无法确认时效，
 * 二者互不掩盖；即便同一批来源里还有当年资料，也不能消除其他来源的提示。
 * 发布时间只说明资料何时发布，不等于内容已核实。
 * @param {{ question?: string, sources?: any[], now?: Date }} input
 * @returns {string[]}
 */
export function reportFreshnessNote({ question, sources, now = new Date() } = {}) {
  const user = String(question ?? '')
  if (!CURRENT_WANT.test(user)) return []
  const scope = classifyYearScope(user)
  // 没写年份的现状问题照旧提示；写了年份的，只认「另起一句也在问现在」。
  const asksCurrent = scope.kind === 'none' ? true : scope.currentToo
  if (!asksCurrent) return []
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

// ── 趋势的资料覆盖范围 ────────────────────────────────────────────────────────
//
// 「2023 年以来的销量趋势」能不能答，取决于本轮资料是否覆盖这条时间轴上的每一年。
// 检索只跑一次、关键词只写一个（Preview 上就是这样），拿到的往往是某一年的报道；
// 这时必须由服务端明确说出「缺哪些年份」，而不是让整理模型自己决定要不要提 ——
// 模型很容易把一年的数字说成整段趋势。

const TREND_WANT = /趋势|走势|变化|增速|逐年|增长情况|跨年对比/
// 「2023 年以来 / 2023 年起 / 2023 年开始」：起点是用户点名的那一年。
const TREND_SINCE = /(?<!\d)((?:19|20)\d{2})\s*年?\s*(?:以来|起|开始|之后|以后)/
// 「近三年 / 最近五年 / 过去 3 年」：从当前年往回数。
const TREND_RECENT = /(?:近|最近|过去)\s*([一二两三四五六七八九十]|\d+)\s*年/
const CN_COUNT = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
// 一次最多判定 6 年：跨度更大时「覆盖」本身说不清，不擅自下结论。
const MAX_TREND_YEARS = 6

/** 用户这句话要求覆盖哪些年份；判断不了（跨度太大 / 不是范围问法）返回空数组。 */
function expectedTrendYears(user, now = new Date()) {
  const current = currentYear(now)
  const span = (from, to) => {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return []
    if (from > to || to - from + 1 > MAX_TREND_YEARS) return []
    return Array.from({ length: to - from + 1 }, (_, index) => String(from + index))
  }
  const since = TREND_SINCE.exec(user)
  if (since) return span(Number(since[1]), current)
  const recent = TREND_RECENT.exec(user)
  if (recent) {
    const count = /^\d+$/.test(recent[1]) ? Number(recent[1]) : CN_COUNT[recent[1]]
    if (Number.isFinite(count) && count >= 2 && count <= MAX_TREND_YEARS) return span(current - count + 1, current)
    return []
  }
  // 「2020 到 2023 的趋势」：用户已经给出两端，这些年份都必须有资料。
  const years = [...new Set(user.match(YEAR_G) ?? [])].map(Number).sort((a, b) => a - b)
  if (years.length >= 2 && years.length <= MAX_TREND_YEARS) return span(years[0], years[years.length - 1])
  return []
}

/**
 * 趋势问法的资料覆盖说明：用户问的时间轴上缺年份时，明确说不构成跨年趋势。
 * 只在**确实在问趋势**（趋势 / 走势 / 增速…）且能判断出年份范围时给。
 * 覆盖年份优先取资料标题/摘要里写到的年份；都没有时退回资料的发布年份（弱证据，但比装作没有强）。
 * @param {{ question?: string, sources?: any[], now?: Date }} input
 * @returns {string[]}
 */
export function reportTrendCoverageNote({ question, sources, now = new Date() } = {}) {
  const user = String(question ?? '')
  if (!TREND_WANT.test(user)) return []
  const expected = expectedTrendYears(user, now)
  if (expected.length < 2) return []
  const covered = new Set()
  for (const source of Array.isArray(sources) ? sources : []) {
    const text = `${source?.title ?? ''} ${source?.snippet ?? ''}`
    const years = text.match(YEAR_G) ?? []
    if (years.length) {
      for (const year of years) covered.add(year)
      continue
    }
    const published = publishedYear(source?.publishedAt)
    if (published) covered.add(String(published))
  }
  const missing = expected.filter(year => !covered.has(year))
  if (!missing.length) return []
  const label = `${expected[0]}–${expected[expected.length - 1]} 年`
  const hit = expected.filter(year => covered.has(year))
  if (!hit.length) {
    return [`本轮资料没有标注可对应的年份，无法确认是否覆盖 ${label}，因此不能给出跨年趋势；下面只按资料原样列出，没有补造年份和数字。`]
  }
  return [`本轮资料只覆盖 ${hit.join('、')} 年，缺少 ${missing.join('、')} 年的资料，因此不能给出 ${label}的完整跨年趋势；下面只按资料原样列出已检索到年份的数据，没有补造缺少年份的数字。`]
}
