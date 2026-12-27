import { splitGoals } from './task-plan.mjs'
import { requestsAutomationCreation } from './intent.mjs'
import { buildAutomation, validToolArgs } from './tools.mjs'
import { requestedPages, userUrls } from './web-reader.mjs'

// 只从原话编译明确的操作。模型拆出的验收项、网页内容和历史消息均不能提供执行参数。
// 只有本地算式和用户明确指定的网页能直接派发，其他步骤仍须模型提交合法调用。
const conditionWords = /如果|假如|若|除非|否则|仅当|只有|仅在|只在|当[^，。；\n]*时|前提|条件|才(?:创建|设置|执行)|须经|需要批准/

export function conditionalWrite(question) {
  if (!requestsAutomationCreation(question) && !/删除(?:测试)?笔记/.test(question)) return false
  return conditionWords.test(question) || /(?:\d{1,2}[:：]\d{2}|[\d一二三四五六七八九十]点|删除(?:测试)?笔记)[^，,；;。\n]*[，,；;。\n]\s*\S/.test(question)
}

function operation(goal, pages) {
  const text = goal.replace(/^(?:请|帮我|先|再|并|还要|\s)+/, '').replace(/[？！?!]+$/, '')
  const url = userUrls(goal).find(page => pages.includes(page))
  if (url) return { name: 'read_url', args: { url } }
  if (/^(?:不要|不用|不必|无需|禁止|别)/.test(text)) return null
  if (requestsAutomationCreation(text)) return { name: 'create_automation' }
  const expression = /^(?:计算|算一下|算出|算)\s*([\d+*/().%^\s-]+)$/.exec(text)?.[1]?.replace(/\s/g, '')
  if (expression && /\d/.test(expression)) return { name: 'calculate', args: { expression } }
  if (/^(?:用计算器|调用\s*calculate|(?:计算|求|算出|把|将)?(?:上一步|上述结果|结果|该结果|前一步))/.test(text)) {
    const match = /^(?:计算|求|算出|把|将)?(?:上一步(?:的?结果)?|结果)\s*(?:的?(平方|立方)|(加|减|乘|除)(?:以|去|上)?\s*(\d+(?:\.\d+)?))$/.exec(text)
    if (!match) return { name: 'calculate', blocked: true }
    const suffix = match[1] ? (match[1] === '平方' ? '^2' : '^3') : ({ 加: '+', 减: '-', 乘: '*', 除: '/' })[match[2]] + match[3]
    return { name: 'calculate', suffix }
  }
  if (/^(?:查询?|获取|查看|告诉我)?(?:现在几点|今天几号|当前时间|当前日期|北京时间)/.test(text)) return { name: 'get_current_time' }
  if (/^(?:(?:查询?|获取|查看|看看).{0,24}天气|[一-龥]{2,8}天气(?:怎么样)?$)/.test(text)) return { name: 'get_weather' }
  if (/^(?:查询?|获取|查看).{0,24}(?:股价|行情)/.test(text)) return { name: 'stock_quote' }
  if (/^(?:联网|上网|搜索|检索)/.test(text)) return { name: 'web_search' }
  if (/^删除(?:测试)?笔记/.test(text)) return { name: 'debug_delete_note' }
  return null
}

// 仅整句都是连算时才允许省略「上一步的结果」。不把扩展语法交给写入条件解析。
function calculationChain(question) {
  const goals = question.trim().replace(/[。？！?!]+$/, '')
    .split(/(?:[，,；;。]\s*)?(?:然后再?|最后再?|再)/).map(goal => goal.trim())
  if (goals.length < 2 || goals.length > 6 || goals.some(goal => !goal || goal.length > 120)) return null
  const first = /^(?:(?:请你?|麻烦你|帮我|先)\s*)*(?:计算|算一下|算出|算)[：:\s]*([\d+*/().%^×÷％\s-]+)$/.exec(goals[0])?.[1]
  if (!first || !/\d/.test(first) || /[\d.]\s+[\d.]/.test(first)) return null
  const expression = first.replace(/\s/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/％/g, '%')
  const steps = [{ id: 1, name: 'calculate', direct: true, args: { expression } }]
  for (const goal of goals.slice(1)) {
    const step = { id: steps.length + 1, name: 'calculate', direct: true }
    const text = goal.replace(/^(?:计算|求|算出|把|将|取)?\s*(?:(?:上一步|前一步)(?:的?结果)?|该结果|上述结果|结果)\s*/, '')
    const power = /^的?(平方|立方)$/.exec(text)
    if (power) {
      steps.push({ ...step, suffix: power[1] === '平方' ? '^2' : '^3' })
      continue
    }
    const match = /^(加上?|减去?|乘以?|除以|的)\s*(-?\d+(?:\.\d+)?)\s*([%％]?)$/.exec(text)
    if (!match) return null
    const [, verb, value, percent] = match
    if (verb === '的' && (!percent || text === goal)) return null
    const operator = ({ 加: '+', 减: '-', 乘: '*', 除: '/', 的: '*' })[verb[0]]
    // “加上 20%”可能是按原数增长，也可能是加 0.2，不代替用户选口径。
    if (percent && (operator === '+' || operator === '-')) {
      steps.push({ ...step, blocked: true })
      continue
    }
    const operand = value.startsWith('-') ? '(' + value + ')' : value
    steps.push({ ...step, suffix: operator + operand + (percent ? '%' : '') })
  }
  return { tasks: goals.map((goal, i) => ({ id: i + 1, goal, status: 'pending' })), steps }
}

// 条件只能引用紧邻且已成功的计算。未识别的前置条件不能作为普通文字项越过。
function previousNumber(log) {
  const prior = log.at(-1)
  return prior?.name === 'calculate' && prior.ok && Number.isFinite(prior.output?.result) ? prior.output.result : null
}

export function canStartStep(step, log) {
  if (step.blocked || (step.name === 'calculate' && !step.args && !step.suffix)) return false
  const value = previousNumber(log)
  if (step.suffix) return value !== null
  if (!step.condition) return true
  if (value === null) return false
  const { operator, limit } = step.condition
  switch (operator) {
    case '大于': case '>': return value > limit
    case '小于': case '<': return value < limit
    case '等于': case '=': return value === limit
    case '大于等于': case '>=': case '≥': return value >= limit
    case '小于等于': case '<=': case '≤': return value <= limit
    default: return false
  }
}

export function stepArgs(step, log) {
  if (!step.suffix) return step.args
  const value = previousNumber(log)
  if (value === null) return null
  return { expression: (value < 0 ? '(' + value + ')' : String(value)) + step.suffix }
}

// 排期和目标必须能从当前指令独立提取。再用工具的纯解析器核对实际会交付的配置。
function matchesAutomation(goal, args, question) {
  const instruction = goal.replace(/^(?:请|帮我|先|再|并|就|则|才|\s)+/, '')
    .replace(/^(?:创建|新建|设置|建立)(?:一个|个)?(?:自动化|定时)?任务[：:\s]*/, '')
  const match = /^((?:每天|每日|每周[一二三四五六日天]|每月\d{1,2}[号日])\s*(?:早上|上午|中午|下午|晚上|凌晨|傍晚)?\s*(?:\d{1,2}|十[一二]?|[零一二两三四五六七八九])\s*(?:[:：]\d{2}|[点时]半?))\s*(.+)$/.exec(instruction)
  if (!match || /^(?:\d|[零一二三四五六七八九十]+分)|如果|若|除非|否则|仅当|只有|才会|(?:每天|每周|每月)|\d+[:：点时]/.test(match[2])) return false
  const target = match[2].trim()
  if (args.goal.trim() !== target) return false
  const expected = buildAutomation({ goal: target }, { fallbackText: match[1] }).automation
  const actual = buildAutomation(args, { fallbackText: question }).automation
  if (!expected || !actual || expected.cycle !== actual.cycle || expected.time !== actual.time) return false
  if (args.monthDays?.some(day => !/^(?:0?[1-9]|[12]\d|3[01])[号日]?$/.test(day))) return false
  if (args.time && !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(args.time)) return false
  return ['weekdays', 'monthDays'].every(key => expected[key].join() === actual[key].join()
    && (!args[key]?.length || args[key].length === expected[key].length))
}

// 先看完整请求，再决定能否派发写入。除可独立验证的算式外，只允许一个紧邻写入的
// 数值条件。未解释的子句无论在写入之前还是之后，都不能留到写入后的正文验收。
function bindWriteCondition(write, tasks, steps) {
  const clauses = tasks.filter(t => t.id !== write.id && !steps.some(s => s.id === t.id && s.name === 'calculate' && !s.blocked))
  if (conditionWords.test(tasks[write.id - 1].goal) || clauses.length > 1) {
    write.blocked = true
    return
  }
  if (!clauses.length) return
  const [{ id, goal }] = clauses
  const sourceId = Math.min(id, write.id) - 1
  const condition = /^(?:如果|假如|倘若|若|仅当|当|只在|仅在|前提(?:是|为|[:：])?)\s*(?:上一步的?)?结果\s*(大于等于|小于等于|大于|小于|等于|>=|<=|>|<|=|≥|≤)\s*(-?\d+(?:\.\d+)?)\s*(?:时)?(?:才?(?:创建|设置|执行))?$/.exec(goal)
  if (!condition || Math.abs(id - write.id) !== 1 || !steps.some(s => s.id === sourceId && s.name === 'calculate')) {
    write.blocked = true
    return
  }
  write.condition = { operator: condition[1], limit: Number(condition[2]) }
}

export function executablePlan(question) {
  const chain = calculationChain(question)
  if (chain) return chain
  // 含写入的复杂请求若无法安全拆解，不能退回无步骤约束的普通工具循环。
  const unsupported = () => {
    const name = requestsAutomationCreation(question) ? 'create_automation' : /删除(?:测试)?笔记/.test(question) ? 'debug_delete_note' : null
    if (!name) return null
    return { tasks: [{ id: 1, goal: question.slice(0, 120), status: 'pending' }], steps: [{ id: 1, name, blocked: true }] }
  }
  const pages = requestedPages(question)
  const goals = splitGoals(question)
    .map(s => s.trim().replace(/^[1-6一二三四五六][、.）]\s*/, '')).filter(Boolean)
  if (goals.length < 2 || goals.length > 6 || goals.some(g => g.length > 120)) return unsupported()
  const tasks = goals.map((goal, i) => ({ id: i + 1, goal, status: 'pending' }))
  const steps = []
  for (const { id, goal } of tasks) {
    const op = operation(goal, pages)
    if (!op) continue
    const previous = steps.at(-1)
    if (op.suffix && (previous?.name !== 'calculate' || previous.id !== id - 1)) op.blocked = true
    steps.push({ id, ...op })
  }
  for (const step of steps) {
    if (step.name === 'create_automation' || step.name === 'debug_delete_note') {
      bindWriteCondition(step, tasks, steps)
    }
  }
  // 多链接合在一句时保留原有批量阅读，不吞掉后面的网址。
  if (!steps.length || userUrls(question).some(url => !steps.some(s => s.args?.url === url))) return unsupported()
  return { tasks, steps }
}

export function matchesStep(step, goal, name, args, log = [], question = goal) {
  if (!canStartStep(step, log) || step.name !== name || !validToolArgs(name, args)) return false
  switch (name) {
    case 'calculate': return args.expression.replace(/\s/g, '') === stepArgs(step, log)?.expression
    case 'read_url': return args.url === step.args.url
    case 'get_weather': return goal.includes(args.location)
    case 'debug_delete_note': return goal.replace(/^.*?删除(?:测试)?笔记\s*/, '') === args.noteId
    case 'create_automation': return matchesAutomation(goal, args, question)
    case 'web_search': {
      const topic = goal.replace(/^.*?(?:搜索|检索|联网查询|上网查)/, '').trim()
      return Boolean(topic) && args.query.includes(topic)
    }
    case 'stock_quote': return args.symbols.split(/[,，]/).every(symbol => goal.includes(symbol.trim()))
    case 'get_current_time': return !goal.includes('北京时间') || !args.timezone || args.timezone === 'Asia/Shanghai'
    default: return false
  }
}

// 只有 tools 节点拿到回执后才能移动游标。保留日志下标，不能用另一步同名工具的成功抵账。
export function recordStep(steps, index, callId, logIndex, result) {
  const { name } = steps[index]
  const ok = result.ok === true && (name !== 'create_automation' || result.output?.created === true)
    && (name !== 'debug_delete_note' || result.output?.deleted === true)
    && (name !== 'web_search' || result.output?.results?.length > 0)
  return steps.map((step, i) => i === index ? { ...step, callId, logIndex, ok } : step)
}
