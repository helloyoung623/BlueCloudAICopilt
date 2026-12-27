// Narrow, deterministic verification of explicit current-turn read/calculation
// deliverables. Never schedules tools, grants access, predicts a write outcome,
// or treats conversation history/model statements as execution receipts.
import { matchesStep, stepArgs } from './executable-plan.mjs'
import { htmlToPlain } from './chat-text.mjs'
import { riskOf } from './tool-policy.mjs'
import { stockQueryCodes, weatherLocationMatches } from './tools.mjs'

const READS = new Set(['calculate','get_weather','get_current_time','stock_quote','web_search','read_url'])
const escape = value => String(value ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
const normal = value => String(value ?? '').replace(/\s+/g,'').replace(/×/g,'*').replace(/÷/g,'/').replace(/\*\*/g,'^')
const scalar = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?'
const nvalue = value => Number(String(value).replace(/,/g,''))
const calcLabels = '(?:计算结果|最终结果|运算结果|结果|答案|得数)'
const budgetLabels = '(?:剩余预算|剩余金额|预算余额|剩余|余额|还剩)'

export function explicitCalculation(question) {
  const original = String(question ?? '').trim()
  // Entire arithmetic instruction only; no quoted examples or discussion of
  // how to calculate. Recognize the particular, unambiguous currency subtraction.
  const clean = original.replace(/^(?:请你|麻烦你|帮我|请|\s)+/, '').replace(/[。？！.!?]+$/, '').trim()
  const math = /^(?:计算|算一下|算出|算|calculate\s+|compute\s+|what is\s+)[\s：:]*([\d+*/().%^×÷\s-]+?)(?:\s*(?:约等于多少|等于多少|是多少|的结果))?(?:[，,\s]*(?:保留\s*\d{1,2}\s*位小数|求近似值))?$/i.exec(clean.replace(/\s+/g, ' ').replaceAll('％', '%'))
  if (math && /\d/.test(math[1]) && /[+*/%^×÷-]/.test(math[1]) && !/[\d.]\s+[\d.]/.test(math[1])) {
    return { expression:normal(math[1]), label:'计算结果', extra:false }
  }
  const amount = '(\\d+(?:\\.\\d+)?)'
  const budget = new RegExp(`^(?:计算|预算)\\s*${amount}\\s*元[，,\\s]*扣除\\s*${amount}\\s*元\\s*(?:与|和|、|及)\\s*${amount}\\s*元(?:后的余额|[，,\\s]*(?:计算余额|还剩多少(?:钱|元)?|余额是多少))(?:[，,\\s]*(再(?:给出|提出)\\s*[^；;。]+))?$`).exec(clean)
  if (budget) return { expression:`${budget[1]}-${budget[2]}-${budget[3]}`, label:'剩余预算', budget:true, extra:Boolean(budget[4]) }
  return null
}

// 只补漏算或算错对象的单一任务。失败的工具、已有正确回执和带有其他目标的轮次均不重放。
export function missingCalculation({ input, tasks, toolLog }) {
  if (input.automationSeed || input.continuation || input.automationRun || input.scheduled || input.reportFormats?.length
    || tasks?.length || toolLog.some(entry => entry.name !== 'calculate' || !entry.ok)) return null
  const target = explicitCalculation(input.lastUserContent)
  if (!target || target.extra || target.expression.length > 200
    || toolLog.some(entry => normal(entry.output?.expression) === target.expression)) return null
  return target.expression
}

function exactNumber(value, expected, question) {
  const actual = nvalue(value)
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false
  if (Number.isInteger(expected)) return actual === expected
  const floating = Number.EPSILON * Math.max(1,Math.abs(actual),Math.abs(expected)) * 8
  const digits = /保留\s*(\d{1,2})\s*位小数/.exec(question)
  if (digits) return Number(digits[1]) <= 12 && Math.abs(actual-Number(expected.toFixed(Number(digits[1])))) <= floating
  if (Math.abs(actual-expected) <= floating) return true
  if (!/约|近似|四舍五入/.test(question)) return false
  const decimals = /\.(\d+)(?:[eE]|$)/.exec(String(value))?.[1]?.length ?? 0
  return Math.abs(actual-expected) <= 0.5 * Math.pow(10,-decimals) + floating
}

function numberClaims(text, pattern) {
  return [...text.matchAll(new RegExp(`${pattern}\\s*(?:的)?\\s*(?:为|是|等于|[:：=]|得到)?\\s*(?:约|大约)?\\s*(${scalar})(?![\\d.])`, 'g'))].filter(m=>{
    const prefix=text.slice(Math.max(text.lastIndexOf('。',m.index),text.lastIndexOf('；',m.index),text.lastIndexOf('\n',m.index))+1,m.index)
    return !/如果|假设|假如|例如|比如|示例|历史|上一次|中间|先前/.test(prefix)
  }).map(m=>m[1])
}

function formulaClaims(text, expression) {
  const compact = normal(text)
  const literal = expression.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')
  return [...compact.matchAll(new RegExp(`(?<![\\d.])${literal}(?:的?结果(?:为|是|等于)?|等于|=)(${scalar})(?![\\d.])`, 'g'))].filter(m=>{
    const prefix=compact.slice(Math.max(compact.lastIndexOf('。',m.index),compact.lastIndexOf('；',m.index),compact.lastIndexOf('，',m.index))+1,m.index)
    return !/如果|假设|假如|例如|比如|示例|历史|上一次|中间|先前/.test(prefix)
  }).map(m=>m[1])
}

function calculationShown(answer, item, all, question) {
  // A whole formula or named result must be associated with this target.
  // A numeral elsewhere in the answer is not evidence of the requested value.
  const claims = formulaClaims(answer,item.expression)
  const calc = all.filter(x=>x.name==='calculate' && !x.intermediate)
  if (item.explicit) {
    claims.push(...numberClaims(answer,item.budget ? budgetLabels : calcLabels))
    if (!claims.length) {
      const only = new RegExp(`^\\s*(${scalar})\\s*(?:元)?\\s*[。.!！]?\\s*$`).exec(answer)
      if (only) claims.push(only[1])
    }
  } else {
    const cn = ['','一','二','三','四','五','六'][item.id] ?? ''
    const ordinal = `(?:第(?:${item.id}${cn?'|'+cn:''})(?:步|项))(?:的)?(?:计算)?(?:结果|得到|得出)?`
    claims.push(...numberClaims(answer,ordinal))
    if (calc.length===1 || item===calc.at(-1)) claims.push(...numberClaims(answer,'(?:最后(?:一步)?(?:的)?结果|最终结果)'))
    if (calc.length===1 && !claims.length) claims.push(...numberClaims(answer,calcLabels))
    if (!claims.length && calc.length>1) {
      const list = new RegExp(`分别(?:为|是|等于)?\\s*(${scalar}(?:\\s*(?:、|和|与|及|，|,)\\s*${scalar})+)`).exec(answer)
      const values = list ? [...list[1].matchAll(new RegExp(scalar,'g'))].map(m=>m[0]) : []
      if (values.length===calc.length) claims.push(values[calc.indexOf(item)])
    }
  }
  return claims.length>0 && claims.every(value=>exactNumber(value,item.value,question))
}

function stockReceiptMatches(output,args) {
  const tokens=String(args?.symbols??'').split(/[,，\s]+/).filter(Boolean)
  if (!tokens.length || tokens.some(token=>!stockQueryCodes(token).length) || !Array.isArray(output?.quotes)) return false
  const expected=[...new Set(stockQueryCodes(args.symbols).map(code=>code.toLowerCase()))]
  const short=code=>code.replace(/^(?:us|sh|sz|hk)/i,'')
  const matched=new Set()
  for(const quote of output.quotes) {
    if (typeof quote?.name!=='string'||!Number.isFinite(quote.price)||typeof quote.code!=='string') return false
    const code=quote.code.toLowerCase()
    const exact=expected.includes(code)?[code]:expected.filter(value=>short(value)===code)
    if(exact.length!==1||matched.has(exact[0]))return false
    matched.add(exact[0])
  }
  return expected.length>0&&matched.size===expected.length
}
function timeReceiptMatches(output,args,goal) {
  const zone=typeof args?.timezone==='string'&&args.timezone.trim()?args.timezone.trim():'Asia/Shanghai'
  // The default timezone is explicit in the tool. Other zones must have been
  // named exactly in this goal; do not infer a city-to-zone mapping from prose.
  return typeof output?.datetime==='string'&&Boolean(output.datetime.trim())&&output.timezone===zone&&zone!=='local'
    && (!goal.includes('北京时间')||zone==='Asia/Shanghai')
    && (zone==='Asia/Shanghai'||goal.includes(zone))
}
export function readReceipt(name, output, args, goal) {
  switch (name) {
    case 'web_search': return Array.isArray(output?.results) && output.results.some(r=>typeof r?.title==='string' && r.title.trim() && typeof r.url==='string' && r.url.trim())
    case 'read_url': return output?.url===args?.url && typeof output.text==='string' && Boolean(output.text.trim())
    case 'get_weather': return weatherLocationMatches(args?.location,output?.location) && [output.temperature,output.todayHigh,output.todayLow].some(value=>typeof value==='string' && /-?\d/.test(value))
    case 'get_current_time': return timeReceiptMatches(output,args,goal)
    case 'stock_quote': return stockReceiptMatches(output,args)
    default: return false
  }
}

function weatherShown(answer,item,all,question) {
  const names = [...new Set([item.args.location,item.output.location.split(/[,，]/)[0].trim()].filter(Boolean))]
  const others = all.filter(x=>x!==item && x.name==='get_weather' && x.args).flatMap(x=>[x.args.location,x.output?.location?.split(/[,，]/)[0].trim()]).filter(Boolean)
  const temps = [item.output.temperature,item.output.todayHigh,item.output.todayLow].map(x=>String(x??'').match(/-?\d+(?:\.\d+)?/u)?.[0]).filter(Boolean).map(Number)
  // Search only the target's own segment, never a different city's adjacent value.
  return names.some(name=>Array.from(answer.matchAll(new RegExp(name.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&'),'g'))).some(match=>{
    let segment=answer.slice(match.index+name.length).split(/[。；;\n]/)[0]
    for(const other of others) if(other!==name && segment.includes(other)) segment=segment.slice(0,segment.indexOf(other))
    const values=[...segment.matchAll(new RegExp(`${scalar}\\s*(?:°C|℃|摄氏度|度)`,'gi'))].map(x=>x[0].match(new RegExp(scalar))[0])
    return values.some(value=>temps.some(temp=>exactNumber(value,temp,question)))
  }))
}

function timeShown(answer,item,all,question) {
  const datetime=item.output.datetime
  const clock=/(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(datetime)
  const date=/(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})/.exec(datetime)
  const wantsDate=/几号|日期/.test(item.goal)
  const wantsTime=/几点|时间/.test(item.goal)
  const wantsSeconds=/秒/.test(item.goal)||/精确到秒|包含秒|时分秒/.test(question)
  const zone=item.output.timezone
  const labels=[zone,...(zone==='Asia/Shanghai'?['北京时间']:[])]
  if(all.filter(x=>x.name==='get_current_time').length===1)labels.push('当前时间','查询时间','现在','当前日期','今天')
  const others=all.filter(x=>x!==item&&x.name==='get_current_time'&&x.verified).flatMap(x=>[x.output.timezone,...(x.output.timezone==='Asia/Shanghai'?['北京时间']:[])])
  const labelPattern=labels.map(label=>label.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')).join('|')
  return [...answer.matchAll(new RegExp(labelPattern,'g'))].some(match=>{
    let segment=answer.slice(match.index+match[0].length).split(/[。；;\n]/)[0]
    for(const other of others)if(other!==match[0]&&segment.includes(other))segment=segment.slice(0,segment.indexOf(other))
    const values=[...segment.matchAll(/(?<!\d)(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?(?!\d)/g)]
    const clockShown=clock&&values.length>0&&values.every(value=>Number(value[1])===Number(clock[1])&&value[2]===clock[2]&&
      (value[3]!==undefined?value[3]===clock[3]:!wantsSeconds))
    const dateShown=date&&new RegExp(`(?<![\\d])(?:${date[1]}[年/.-])?0?${Number(date[2])}[月/.-]0?${Number(date[3])}(?:日|号)?(?![\\d])`).test(segment)
    return wantsDate?Boolean(dateShown&&(!wantsTime||clockShown)):Boolean(clockShown)
  })
}

function stockShown(answer,item,all,question) {
  const quotes=item.output.quotes.filter(q=>typeof q?.name==='string'&&Number.isFinite(q.price))
  const otherNames=all.flatMap(x=>x.name==='stock_quote'&&x.output?.quotes?x.output.quotes.flatMap(q=>[q?.name,q?.code]).filter(Boolean):[])
  return quotes.every(quote=>[quote.name,quote.code].filter(Boolean).some(name=>{
    const label=String(name).replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')
    return [...answer.matchAll(new RegExp(label,'gi'))].some(match=>{
      let segment=answer.slice(match.index+match[0].length).split(/[。；;\n]/)[0]
      for(const other of otherNames) if(other!==name && other!==quote.name && other!==quote.code && segment.includes(other)) segment=segment.slice(0,segment.indexOf(other))
      const claims=numberClaims(segment,'(?:当前价格|当前股价|股价|现价|报价|价格)')
      const direct=new RegExp(`^\\s*(?:[:：=]|为|是)?\\s*(${scalar})(?![\\d.])`).exec(segment)
      if(direct)claims.push(direct[1])
      return claims.length>0&&claims.every(value=>exactNumber(value,quote.price,question))
    })
  }))
}

function facts(item,question) {
  if (item.name==='calculate') {
    const digits=/保留\s*(\d{1,2})\s*位小数/.exec(question)
    const rounded=digits&&Number(digits[1])<=12?`，保留 ${Number(digits[1])} 位小数为 ${item.value.toFixed(Number(digits[1]))}`:''
    return `${item.budget?'剩余预算':item.explicit?'计算结果':`第${item.id}步计算结果`}：${escape(item.expression)} = ${escape(item.value)}${item.budget?' 元':''}${rounded}。`
  }
  const output=item.output
  if (item.name==='get_weather') return `${escape(item.args.location)}：${[output.temperature&&'当前气温 '+output.temperature,output.todayHigh&&'最高 '+output.todayHigh,output.todayLow&&'最低 '+output.todayLow].filter(Boolean).map(escape).join('，')}。`
  if (item.name==='get_current_time') return `查询到的时间：${escape(output.datetime)}（${escape(output.timezone)}）。`
  if (item.name==='stock_quote') return output.quotes.filter(q=>typeof q?.name==='string'&&Number.isFinite(q?.price)).slice(0,6).map(q=>`${escape(q.name)}：${escape(q.price)}`).join('；')+'。'
  if (item.name==='web_search') return `该检索返回的资料：${output.results.filter(r=>typeof r?.title==='string'&&r.title.trim()).slice(0,3).map(r=>escape(r.title.slice(0,120))).join('；')}。`
  return `已读取指定网页正文：${escape(output.url)}。`
}

function boundEvidence(state) {
  const steps = state.planSteps ?? []
  if (!steps.length || steps.some(step=>!READS.has(step.name))) return null
  return steps.map((step,index)=>{
    const goal=state.tasks?.find(task=>task.id===step.id)?.goal
    const receipt=state.toolLog[step.logIndex]
    const item={id:step.id,name:step.name,goal,intermediate:step.name==='calculate' && Boolean(steps[index+1]?.suffix)}
    if (step.ok!==true) return {...item,verified:false}
    if (!goal || !receipt?.ok || receipt.callId!==step.callId || receipt.name!==step.name) return {...item,verified:false,uncertain:true}
    let args
    try { args=JSON.parse(receipt.raw) } catch { if(step.name==='calculate') args={expression:receipt.output?.expression} }
    if (!args || !matchesStep(step,goal,step.name,args,state.toolLog.slice(0,step.logIndex),state.input.lastUserContent)) return {...item,verified:false,uncertain:true}
    if (step.name==='calculate') {
      const expected=stepArgs(step,state.toolLog.slice(0,step.logIndex))?.expression
      if (!expected || !Number.isFinite(receipt.output?.result) || normal(receipt.output?.expression)!==normal(expected)) return {...item,verified:false,uncertain:true}
      return {...item,verified:true,expression:normal(expected),value:receipt.output.result}
    }
    if (!readReceipt(step.name,receipt.output,args,goal)) return {...item,verified:false,uncertain:true}
    return {...item,verified:true,args,output:receipt.output}
  })
}

// 只解释实际失败的这一项，不能拿其他算式的错误代替。计算器的内部错误不回显。
function calculationIssue(state, explicit, first) {
  const step = state.planSteps?.find(s => s.id === first.id && s.direct)
  if (!step && !explicit) return null
  const where = step ? '第' + step.id + '步' : '本次计算'
  const failed = step ? state.toolLog[step.logIndex] : state.toolLog.find(entry => {
    if (entry.name !== 'calculate' || entry.ok) return false
    try { return normal(JSON.parse(entry.raw).expression) === explicit.expression } catch { return false }
  })
  const error = failed?.name === 'calculate' && !failed.ok && (!step || failed.callId === step.callId)
    ? failed.output?.error : ''
  if (step?.blocked || /百分比.*歧义/.test(error)) {
    return where + '的百分比运算有歧义，请改用明确的乘除或小数表达式。'
  }
  if (error === '除数不能为零') return where + '的除数为零，无法继续计算。'
  if (step) return where + '未取得有效结果，已停止后续计算。'
  return null
}

export function verifyDelivery(state,answerHtml) {
  const question=state.input.lastUserContent
  // Quoted or supplied text is content to transform, not a new execution
  // obligation, even if an older plan splitter found action-like phrases.
  if (/^(?:请|帮我|请你|\s)*(?:(?:总结|整理|改写|润色|翻译|提炼|概括)(?:一下)?(?:以下|下面|这段|这份|这篇|原文|文本|记录|材料)|(?:写|起草|拟|创作)(?:一篇|一份|一个|一段|一句)?(?:关于[^，。；]{0,80}的)?(?:示例|教程|小说|故事|草稿|模板|计划))/.test(question)) return null
  // A mixed plan that can write is deliberately not reinterpreted here.
  if (state.planSteps?.some(step=>!READS.has(step.name)) || state.toolLog.some(entry=>['write','dangerous'].includes(riskOf(entry.name)))) return null
  let items=boundEvidence(state)
  const explicit=items?null:explicitCalculation(question)
  if (!items && !explicit) return null
  if (explicit) {
    const receipt=state.toolLog.find(entry=>entry.name==='calculate' && entry.ok===true
      && normal(entry.output?.expression)===explicit.expression && Number.isFinite(entry.output?.result))
    items=[{...explicit,explicit:true,id:1,name:'calculate',verified:Boolean(receipt),value:receipt?.output?.result}]
  }
  const answer=htmlToPlain(answerHtml)
  const missing=items.filter(item=>!item.verified)
  const wrong=items.filter(item=>item.verified && (item.name==='calculate' && !item.intermediate && !calculationShown(answer,item,items,question)
    || item.name==='get_weather' && (/气温|温度|最高|最低/.test(item.goal)||/\d\s*(?:°C|℃|摄氏度|度)/i.test(answer)) && !weatherShown(answer,item,items,question)
    || item.name==='get_current_time' && !timeShown(answer,item,items,question)
    || item.name==='stock_quote' && (/股价|价格|多少|报价|收盘|点位|点数/.test(item.goal)||numberClaims(answer,'(?:当前价格|当前股价|股价|现价|报价|价格)').length>0) && !stockShown(answer,item,items,question)))
  if (answer && !missing.length && !wrong.length) return {text:answerHtml}
  const confirmed=items.filter(item=>item.verified)
  const lines=confirmed.map(item=>`<p>${facts(item,question)}</p>`)
  const issue = missing.length && calculationIssue(state, explicit, missing[0])
  if (issue) lines.push('<p>' + issue + '</p>')
  else if (missing.length) lines.push(`<p>没有找到与其余要求对应的成功执行记录，无法确认完成：${missing.map(item=>escape(item.goal??item.label??item.name)).join('、')}。</p>`)
  // A proven calculation can be deterministically corrected without another
  // model call. Never present unrelated tool output as the missing target.
  const extra=explicit?.extra || (state.tasks??[]).some(task=>!items.some(item=>item.id===task.id))
  // Query fallback provides verified facts, not necessarily the user's full
  // requested comparison/forecast/analysis. Only exact arithmetic can be
  // deterministically repaired and counted complete without another review.
  const partial=missing.length || extra || confirmed.some(item=>item.name!=='calculate')
  if (!missing.length && partial) lines.push('<p>以上是本轮已核实的执行结果，其余要求尚未确认完成。</p>')
  const status=partial ? (confirmed.length?'partial':missing.some(item=>item.uncertain)?'unknown':'failed') : undefined
  return {text:lines.join(''),status}
}
