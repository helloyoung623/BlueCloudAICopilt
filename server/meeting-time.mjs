const zones = new Map([
  ['Asia/Shanghai', '北京 上海 广州 深圳 杭州 成都 重庆 中国'],
  ['Asia/Hong_Kong', '香港'], ['Asia/Taipei', '台北'], ['Asia/Singapore', '新加坡'],
  ['Asia/Tokyo', '东京'], ['Asia/Seoul', '首尔'], ['Asia/Bangkok', '曼谷'],
  ['Asia/Dubai', '迪拜'], ['Asia/Kolkata', '新德里 孟买 班加罗尔'],
  ['Europe/Lisbon', '里斯本'], ['Europe/London', '伦敦'], ['Europe/Paris', '巴黎'], ['Europe/Berlin', '柏林 法兰克福 慕尼黑'],
  ['Europe/Amsterdam', '阿姆斯特丹'], ['Europe/Zurich', '苏黎世'], ['Europe/Moscow', '莫斯科'],
  ['America/New_York', '纽约 波士顿 华盛顿'], ['America/Chicago', '芝加哥'],
  ['America/Denver', '丹佛'], ['America/Los_Angeles', '洛杉矶 旧金山 西雅图'],
  ['America/Toronto', '多伦多'], ['America/Vancouver', '温哥华'],
  ['Australia/Sydney', '悉尼'], ['Australia/Melbourne', '墨尔本'],
  ['Pacific/Auckland', '奥克兰'], ['UTC', 'UTC'],
].flatMap(([zone, names]) => names.split(' ').map(name => [name, zone])))

const city = `(${[...zones.keys()].join('|')})(?:当地)?(?:时间)?`
const date = /(今天|明天|后天|\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2}(?!\d))/
const time = /(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2}|十[一二]?|[一二两三四五六七八九])(?::(\d{2})|[点时](半|\d{1,2}分?)?)/
function conversionPattern(dateOptional = false) {
  const day = dateOptional ? `(?:${date.source})?` : date.source
  return new RegExp(
    `^(?:${city})?\\s*${day}\\s*(?:${city})?\\s*${time.source}\\s*(?:${city})?\\s*` +
    /(?:[（(]?(第一次|第二次)[）)]?\s*)?[，,]?\s*(?:对应|相当于|换算成|换算为|是)?\s*(.+)$/.source,
  )
}
const conversion = conversionPattern()
const conversionWithoutDate = conversionPattern(true)

function parse(question, allowMissingDate = false) {
  if (typeof question !== 'string' || question.length > 200) return null
  let text = question.trim().replace(/：/g, ':').replace(/^(?:请问|请帮我|帮我)?(?:查一下|换算一下)?\s*/, '')
  const end = /(?:分别|各)?(?:是|为|的)?(?:几点(?:钟)?|什么时间)(?:呢|吗)?[？?。！!]*$/
  if (!end.test(text)) return null
  text = text.replace(end, '').trim()
  const match = (allowMissingDate ? conversionWithoutDate : conversion).exec(text)
  let cities, local
  if (match) {
    const [, first, day, middle, period, hour, minute, minutes, last, occurrence, targets] = match
    const sources = [first, middle, last].filter(Boolean)
    if (sources.length !== 1) return null
    cities = [...sources, ...cityList(targets)]
    local = { day, period, hour, colon: minute !== undefined, minutes: minute ?? minutes, occurrence }
  } else {
    cities = cityList(text.replace(/^(?:现在|当前|此刻)|(?:现在|当前|此刻)$/, '').replace(/分别$/, ''))
  }
  if (cities.length < 2 || cities.length > 8 || !cities.every(name => zones.has(name))) return null
  if (new Set(cities).size !== cities.length) return null
  return { cities, local }
}

function cityList(text) {
  return text.split(/(?:、|,|，|和|与|以及|及)/).map(name => name.trim().replace(/(?:当地)?时间$/, ''))
}

const dayMs = 86_400_000
const formatters = new Map()

// 用 UTC 时间戳表示当地表盘读数，避免依赖服务进程的时区。
function wallClock(instant, zone) {
  if (!formatters.has(zone)) {
    formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }))
  }
  const parts = formatters.get(zone).formatToParts(instant)
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(p => [p.type, Number(p.value)]))
  return Date.UTC(year, month - 1, day, hour, minute)
}

function requestedClock({ day, period, hour, colon, minutes }, now, zone) {
  const relative = ['今天', '明天', '后天'].indexOf(day)
  let midnight
  if (relative >= 0) {
    midnight = (Math.floor(wallClock(now, zone) / dayMs) + relative) * dayMs
  } else {
    const [year, month, date] = day.match(/\d+/g).map(Number)
    midnight = Date.UTC(year, month - 1, date)
    const value = new Date(midnight)
    if (year < 1970 || year > 9998 || value.getUTCMonth() + 1 !== month || value.getUTCDate() !== date) return NaN
  }
  const chinese = ['零','一','二','三','四','五','六','七','八','九','十','十一','十二'].indexOf(hour.replace('两', '二'))
  let h = chinese >= 0 ? chinese : Number(hour)
  const m = minutes === '半' ? 30 : Number(minutes?.replace(/分$/, '') ?? 0)
  if (!Number.isInteger(h) || !Number.isInteger(m) || h > 23 || m > 59 || (period && (h > 12 || h === 0))) return NaN
  // Bare 1–12 o'clock without a period is ambiguous. Two-digit HH:mm is explicit 24-hour notation.
  if (!period && h >= 1 && h <= 12 && !(colon && /^\d{2}$/.test(hour))) return NaN
  if (h === 12 && ['早上', '上午', '下午', '晚上'].includes(period)) return NaN
  if (period === '中午' && h !== 12) return NaN
  if (period === '下午' || period === '晚上') h += 12
  if (period === '凌晨') h %= 12
  return midnight + (h * 60 + m) * 60_000
}

function render(city, instant) {
  const local = wallClock(instant, zones.get(city))
  const offset = (local - instant) / 60_000
  const absolute = Math.abs(offset)
  const bias = [Math.floor(absolute / 60), absolute % 60].map(value => String(value).padStart(2, '0')).join(':')
  return `${city} ${new Date(local).toISOString().slice(0, 16).replace('T', ' ')}（UTC${offset < 0 ? '-' : '+'}${bias}）`
}

// Preserve the old strict parser contract. The routing layer can ask about a
// well-formed conversion missing a date instead of letting a model invent one.
export function meetingTimeClarification(question) {
  const parsed = parse(question, true)
  if (parsed?.local && !parsed.local.day) {
    return { incomplete: true, text: '请说明来源城市的具体日期（含年份，或当地今天/明天），以及明确的 24 小时时刻或上午/下午，再换算。' }
  }
  // Format check only. The epoch is not used as an answer or to determine
  // today's real date; the current-time tool supplies relative dates.
  if (parsed?.local && !Number.isFinite(requestedClock(parsed.local, 0, zones.get(parsed.cities[0])))) {
    return { incomplete: true, text: '请核对日期并明确上午/下午，或使用 24 小时格式 HH:mm，例如 09:00。' }
  }
  return null
}

export function meetingTimeAnswer(question, instant) {
  const parsed = parse(question)
  if (!parsed) return null
  const { cities, local } = parsed
  const timezone = zones.get(cities[0])
  if (instant === null) return { timezone }
  // Only checked UTC ISO time from the trusted time tool is accepted. Date.parse
  // can normalize invalid calendar dates, so round-trip before using it.
  const iso = typeof instant === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(instant)
  const parsedTime = iso ? Date.parse(instant) : NaN
  const exact = Number.isFinite(parsedTime) && new Date(parsedTime).toISOString() === iso[1] + '.' + (iso[2] ?? '').padEnd(3,'0') + 'Z'
  let at = exact ? Math.floor(parsedTime / 60_000) * 60_000 : NaN
  if (!Number.isFinite(at)) return { incomplete: true, text: '未能获取当前时间，请稍后重试。' }
  return convertMeetingTime(parsed, at)
}

function convertMeetingTime({ cities, local }, at) {
  const timezone = zones.get(cities[0])
  if (local) {
    const wall = requestedClock(local, at, timezone)
    if (!Number.isFinite(wall)) return { incomplete: true, text: '请检查日期（1970–9998 年）与时间，明确上午/下午或使用两位小时的 24 小时制 HH:mm，例如 09:00。' }
    // 取切换日前后的偏移，再反向校验。跳时没有解，回拨可能有两个解。
    const offsets = new Set([wall - dayMs, wall + dayMs].map(t => wallClock(t, timezone) - t))
    const candidates = [...offsets].map(offset => wall - offset).filter(t => wallClock(t, timezone) === wall).sort((a, b) => a - b)
    if (!candidates.length) return { incomplete: true, text: `${cities[0]}当天因时区调整不存在这个当地时间，请换一个时间。` }
    if (candidates.length > 1) {
      if (!local.occurrence) return { incomplete: true, text: `${cities[0]}当天因时钟回拨，这个当地时间会出现两次，请说明是第一次还是第二次。` }
      at = candidates[local.occurrence === '第一次' ? 0 : 1]
    } else {
      if (local.occurrence) return { incomplete: true, text: '该当地时刻没有两次重复，请核对是否需要指定第一次或第二次。' }
      at = candidates[0]
    }
  }
  return { text: cities.map(name => render(name, at)).join('\n') }
}

// Only explicit full user requests or the authenticated clarification response
// itself can become a deterministic time turn. A signed token is not authority
// to call tools: the caller still must check the current run's tool permissions.
export function meetingTimeTurn(input) {
  if (!input || input.scheduled || input.automationRun || input.automationSeed || input.workbenchRound
    || input.workbenchNeedsClarify || input.reportFormats?.length || input.reportNeedsFormatChoice) return null
  let question = input.lastUserContent
  if (input.continuation) {
    if (input.continuation.source !== 'clarification' || input.continuation.known?.deterministicMeeting !== true) return null
    if (input.continuation.skipped) return { skipped: true }
    const answer = input.continuation.answers?.['0']?.text
    // Generic card routing preserves the original question in lastUserContent.
    // The verified replacement must still occur in the actual current user
    // submission, not an older user message or a model-generated summary.
    const last=input.messages?.at(-1)
    const submitted=input.messages?.length ? (last?.role==='user'?last.content:'') : question
    if (typeof answer !== 'string' || !answer.trim() || !String(submitted ?? '').includes(answer.trim())) {
      return { clarification: '请完整重述来源城市、日期、时刻和目标城市。' }
    }
    question = answer.trim()
  }
  const clarification = meetingTimeClarification(question)
  if (clarification) return { clarification: clarification.text }
  const parsed = parse(question)
  if (parsed?.cities) {
    // With a complete date the wall-clock conversion does not depend on now;
    // do not manufacture a time-tool event or perform a needless read.
    if (parsed.local?.day && /^\d{4}/.test(parsed.local.day)) {
      const result = convertMeetingTime(parsed, undefined)
      return result.incomplete ? { clarification: result.text } : { result }
    }
    return { question, timezone: zones.get(parsed.cities[0]) }
  }
  return input.continuation ? { clarification: '请完整重述来源城市、日期、时刻和目标城市。' } : null
}
