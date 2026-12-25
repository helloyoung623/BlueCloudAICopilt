// 自动化任务缺参时的确定性卡片题目与结构化答案解析。
//
// 不从模型正文里猜问题，直接由 create_automation 返回的 missing 构造题目；
// 用户回答也按题目顺序结构化解析，避免续接轮把标题、目标、周期等已知条件丢掉。

import { prepareQuestionGroup } from './ask-user-question.mjs'

const AUTOMATION_WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const WEEKDAY_ALIAS = {
  '一': '周一', '二': '周二', '三': '周三', '四': '周四', '五': '周五', '六': '周六', '日': '周日', '天': '周日',
  '1': '周一', '2': '周二', '3': '周三', '4': '周四', '5': '周五', '6': '周六', '7': '周日',
}

const FIELD_ORDER = ['goal', 'cycle', 'time', 'weekdays', 'monthDays']
const MAX_QUESTIONS = 4

export function questionSpecs(missing, cycle = '') {
  const has = field => Array.isArray(missing) && missing.includes(field)
  const when = cycle && cycle !== '仅一次' ? `${cycle}` : ''
  const specs = {
    goal: { title: '这个任务到点具体要做什么？', type: 'text' },
    cycle: { title: '希望多久执行一次？', type: 'single', options: ['每天', '每周', '每月', '仅一次'], allowOther: false },
    time: { title: when ? `希望${when}几点执行？` : '希望几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true },
    // 周一至周日 7 天放不进「连同其他最多 5 个选项」，用语义化的两天分类 + 其他自由填写。
    weekdays: { title: '每周哪几天执行？', type: 'multiple', options: ['工作日', '周末'], allowOther: true },
    monthDays: { title: '每月几号执行？', type: 'text' },
  }
  return FIELD_ORDER.filter(has).slice(0, MAX_QUESTIONS).map(field => ({ field, ...specs[field] }))
}

/** 由 create_automation 的 missing 构造一张卡（最多 4 题），经 prepareQuestionGroup 校验。 */
export function buildAutomationQuestions(output = {}) {
  const specs = questionSpecs(output?.missing, output?.known?.cycle || output?.cycle || '')
  if (!specs.length) return { fields: [], questions: [] }
  const questions = prepareQuestionGroup({ questions: specs.map(({ field, ...question }) => question) }, '')
  return { fields: specs.map(spec => spec.field), questions }
}

function clean(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
}

function answerTexts(answer) {
  if (!answer || typeof answer !== 'object') return []
  const list = Array.isArray(answer.values) ? answer.values.map(clean).filter(Boolean) : []
  const other = answer.otherSelected ? clean(answer.other) : ''
  const text = clean(answer.text)
  if (other && !list.includes(other)) list.push(other)
  if (text && !list.includes(text)) list.push(text)
  return list.filter(value => value !== '其他' && value !== '已跳过')
}

function isSkipped(answer, values) {
  if (!answer || answer.skipped === true) return true
  return values.length === 0
}

function parseTime(values) {
  for (const value of values) {
    const hhmm = /^([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)$/.exec(value)
    if (hhmm) return `${String(Number(hhmm[1])).padStart(2, '0')}:${hhmm[2]}`
    const cn = /^(?:早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*点\s*(半|\d{1,2}分?)?$/.exec(value)
    if (cn) {
      let hour = Number(cn[1])
      if (/下午|晚上/.test(value) && hour < 12) hour += 12
      const minute = cn[2] === '半' ? 30 : cn[2] ? Number(cn[2].replace('分', '')) : 0
      if (hour <= 23 && minute <= 59) return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    }
  }
  return ''
}

function parseWeekdays(values) {
  const out = []
  for (const value of values) {
    if (value === '工作日') {
      for (const day of AUTOMATION_WEEKDAYS.slice(0, 5)) if (!out.includes(day)) out.push(day)
    } else if (value === '周末') {
      for (const day of AUTOMATION_WEEKDAYS.slice(5)) if (!out.includes(day)) out.push(day)
    } else {
      const matches = value.match(/(?:周|星期|礼拜)?\s*([一二三四五六日天1-7])/g) ?? []
      for (const match of matches) {
        const key = match.replace(/^(?:周|星期|礼拜)\s*/, '').trim()
        const day = WEEKDAY_ALIAS[key]
        if (day && !out.includes(day)) out.push(day)
      }
    }
  }
  return out.sort((a, b) => AUTOMATION_WEEKDAYS.indexOf(a) - AUTOMATION_WEEKDAYS.indexOf(b))
}

function parseMonthDays(values) {
  const out = []
  for (const value of values) {
    for (const match of value.matchAll(/(\d{1,2})\s*[号日]?/g)) {
      const day = Number(match[1])
      const label = `${day}号`
      if (day >= 1 && day <= 31 && !out.includes(label)) out.push(label)
    }
  }
  return out.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
}

/**
 * 把前端结构化回答按字段顺序转成 create_automation 参数。
 * 任何缺项都无法解析时标 skipped=true，绝不替用户补默认值。
 */
export function automationAnswersToArgs(fields, answers = {}) {
  const args = {}
  const skipped = []
  if (!Array.isArray(fields)) return { args, skipped }
  fields.forEach((field, index) => {
    const values = answerTexts(answers?.[String(index)])
    if (isSkipped(answers?.[String(index)], values)) { skipped.push(field); return }
    if (field === 'time') {
      const value = parseTime(values)
      if (value) args.time = value
      else skipped.push(field)
    } else if (field === 'cycle') {
      if (['每天', '每周', '每月', '仅一次'].includes(values[0])) args.cycle = values[0]
      else skipped.push(field)
    } else if (field === 'weekdays') {
      const days = parseWeekdays(values)
      if (days.length) args.weekdays = days
      else skipped.push(field)
    } else if (field === 'monthDays') {
      const days = parseMonthDays(values)
      if (days.length) args.monthDays = days
      else skipped.push(field)
    } else if (field === 'goal') {
      if (values[0].length >= 2) args.goal = values[0]
      else skipped.push(field)
    }
  })
  return { args, skipped }
}
