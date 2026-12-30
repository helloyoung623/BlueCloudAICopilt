import { TOOL_META, isBroadTodayNewsRequest } from './tools.mjs'

/**
 * 把一次工具调用翻译成用户能看懂的动作说明。
 * 关键：不展示工具名（calculate / get_weather），必须带执行对象，
 * 例如「获取重庆天气」而不是「查询；获取实时天气」。
 */
export function describeToolAction(name, args) {
  const input = args && typeof args === 'object' ? args : {}
  const clip = (value, max = 36) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    return text.length > max ? `${text.slice(0, max)}…` : text
  }
  if (name === 'get_weather') {
    const location = clip(input.location, 20)
    const days = Number(input.days) || 1
    const span = days > 1 ? `未来${Math.min(days, 7)}天` : ''
    return location ? `获取${location}${span}天气` : '获取指定地点天气'
  }
  if (name === 'get_current_time') return '获取当前日期与时间'
  if (name === 'calculate') {
    // 面向用户的算式用 × ÷ 而不是 * /，「计算 99*88」读起来不像话
    const expression = clip(String(input.expression ?? '').replace(/\*/g, '×').replace(/\//g, '÷'), 40)
    return expression ? `计算 ${expression}` : '计算数学表达式'
  }
  if (name === 'web_search') {
    const query = clip(input.query, 30)
    return query ? `搜索「${query}」` : '搜索最新信息'
  }
  if (name === 'stock_quote') {
    const symbols = clip(String(input.symbols ?? ''), 20)
    return symbols ? `查询${symbols}行情` : '查询股票行情'
  }
  if (name === 'create_automation') {
    const title = clip(input.title, 20)
    return title ? `创建自动化任务「${title}」` : '创建自动化任务'
  }
  if (name === 'create_workbench') {
    const title = clip(input.name, 16)
    return title ? `构建工作台「${title}」` : '构建工作台'
  }
  if (name === 'load_skill') {
    const skill = clip(input.name, 20)
    return skill ? `加载技能「${skill}」` : '加载技能'
  }
  return String(TOOL_META[name]?.label ?? name).split('；').pop()?.trim() || name
}

/**
 * 一句话行动说明里的「目标短语」。刻意与动作文案（describeToolAction）措辞不同：
 * 行动说明讲这一轮要达成什么，动作讲具体执行了什么，避免两层文案一字不差地重复。
 */
function describeToolGoal(name, args) {
  const input = args && typeof args === 'object' ? args : {}
  const clip = (value, max = 20) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    return text.length > max ? `${text.slice(0, max)}…` : text
  }
  if (name === 'get_weather') {
    const location = clip(input.location)
    const days = Math.min(7, Number(input.days) || 1)
    return `查看${location || '当地'}${days > 1 ? `未来 ${days} 天的` : '的'}天气预报`
  }
  if (name === 'get_current_time') return describeToolAction(name, args)
  if (name === 'web_search') {
    const query = clip(input.query, 30)
    return query ? `查找与「${query}」相关的信息` : '查找最新信息'
  }
  if (name === 'stock_quote') return `查询${clip(input.symbols) || '指定证券'}的实时行情`
  if (name === 'create_automation') {
    const task = clip(input.title || input.goal)
    return task ? `检查「${task}」的定时任务设置是否齐全` : '核对自动化任务条件'
  }
  return describeToolAction(name, args)
}

// 意图集合的标题短语。
const INTENT_TOPIC = {
  get_weather: '天气查询',
  get_current_time: '时间查询',
  calculate: '算式计算',
  data_compute: '数据计算',
  web_search: '资料检索',
  read_url: '阅读网页',
  stock_quote: '行情查询',
  create_automation: '自动化配置',
  create_workbench: '工作台构建',
}
// 真实工具 → 意图类型。
const TOOL_INTENT_TYPE = {
  get_weather: 'read',
  web_search: 'read',
  stock_quote: 'read',
  get_current_time: 'read',
  calculate: 'run',
  data_compute: 'run',
  create_automation: 'execute',
  create_workbench: 'generate',
}

function intentSetTitle(actions) {
  const topics = []
  for (const { name } of actions) {
    const topic = INTENT_TOPIC[name] ?? '任务执行'
    if (topic && !topics.includes(topic)) topics.push(topic)
  }
  return topics.slice(0, 3).join('与') || '执行过程'
}

/**
 * 只根据实际工具调用生成执行步骤；slots 将每个调用对应到它的步骤。
 */
export function buildPlanRound(toolCalls, question, toolLog) {
  const actions = toolCalls.map((tc) => {
    let args = {}
    try { args = JSON.parse(tc.function.arguments || '{}') } catch { /* 参数异常时用无对象文案 */ }
    return {
      name: tc.function.name,
      action: describeToolAction(tc.function.name, args),
      goal: describeToolGoal(tc.function.name, args),
      query: String(args?.query ?? '').replace(/\s+/g, ' ').trim(),
    }
  })

  const intents = []
  const slots = []
  actions.forEach(({ name, action }, index) => {
    intents.push({ type: TOOL_INTENT_TYPE[name] ?? 'read', text: action, status: 'running' })
    slots.push(index)
  })

  // 只从本批实际调用和之前的执行记录生成公开说明，不使用模型正文或计划 JSON。
  const searchOnly = actions.every(action => action.name === 'web_search')
  const goals = [...new Set(actions.map(action => action.goal))]
  const previousSearch = toolLog.filter(entry => entry.name === 'web_search').at(-1)
  // 工具行已经说明算式、时间和技能名，重复报幕没有新增信息。
  let summary = ''
  if (searchOnly && isBroadTodayNewsRequest(question)) {
    summary = previousSearch ? '再查一下今天还有哪些重要报道。' : '先从今天发布的报道里筛选重要事件。'
  } else if (searchOnly) {
    const topics = [...new Set(actions.map(action => action.query).filter(Boolean))]
    const names = topics.slice(0, 2).map(q => `「${q.length > 24 ? q.slice(0, 24) + '…' : q}」`).join('和')
    const subject = names ? `${names}${topics.length > 2 ? '等主题' : ''}` : '这个主题'
    if (previousSearch && !previousSearch.ok) summary = `上次检索没有成功，再查一次${subject}。`
    else if (previousSearch) summary = '' // 新主题由工具行直接显示，不重复报幕；批量缺口检索单独展示。
    else summary = topics.length > 1 ? `分开查找${subject}的资料。` : `查一下${subject}的相关资料。`
  } else if (actions.every(a => a.name === 'create_automation')) {
    summary = goals.length === 1 ? `创建前，先${goals[0]}。` : '逐项核对各个任务的执行时间和重复周期。'
  } else if (actions.every(a => a.name === 'get_weather')) {
    summary = goals.length > 1 ? '把几份天气预报放在一起看，方便比较。' : toolLog.length ? '' : `先${goals[0]}。`
  } else if (goals.length === 2 && actions.some(a => a.goal !== a.action)) {
    summary = `${goals[0]}，并${goals[1]}。`
  } else if (goals.length === 1 && actions[0].goal !== actions[0].action && !toolLog.length) {
    summary = `${goals[0]}。`
  }
  return { summary, title: intentSetTitle(actions), intents, slots }
}
