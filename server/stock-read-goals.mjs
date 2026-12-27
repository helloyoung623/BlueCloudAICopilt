// Pure closed-grammar extraction and per-object proof for explicitly requested
// quotes. These descriptors are not an execution plan, a permission grant or
// a retry decision. The caller must still use the existing tool authorization,
// budget and trusted current-turn receipt ledger. Ordinary single requests,
// model-derived topics, unknown dependencies and mixed operations stay on the
// existing path. No webpage/search discovery or external calls here.
import { executablePlan } from './executable-plan.mjs'
import { readReceipt } from './delivery-evidence.mjs'
import { stockQueryCodes, validToolArgs } from './tools.mjs'

const clean = value => String(value??'').trim().replace(/^(?:(?:请帮我|请你|帮我|麻烦你|请|先|再|并)\s*)+/u,'').replace(/[。？！!?]+$/u,'').trim()
const normalize = value=>String(value).trim().toLowerCase()
const maxGroup = 6
const maxGoals = 12
const uncertainClause = /如果|假如|若是|若|除非|否则|仅当|只有|只在|前提|条件|根据(?:上一步|结果)|上一步|上述结果|前一步/u

// Normalize only explicit existing provider tokens. Bare unsupported tickers
// are not inferred into a market; ambiguous generic “大盘” is not assumed A股.
function exactCodes(tokens) {
  if (!tokens.length || tokens.some(token=>!token || token==='大盘' || !stockQueryCodes(token).length)) return null
  return [...new Set(tokens.flatMap(token=>stockQueryCodes(token).map(normalize))) ]
}

function stockGroup(goal,id) {
  const text=clean(goal)
  const match=/^(?:查询|查|获取|查看)(?:一下)?\s*(?:当前|实时)?\s*(.+?)\s*(?:的)?\s*(?:实时)?(?:股价|行情|报价|点位)$/u.exec(text)
  if (!match) return null
  const raw=match[1].trim().replace(/的$/u,'').trim()
  // Explicit independent list only; no inferred company names, semantically
  // related tickers, quoted examples, or extra analysis following the read.
  const tokens=raw.split(/\s*(?:以及|和|与|及|、|，|,)\s*|\s+/u).map(value=>value.trim())
  const codes=exactCodes(tokens)
  if (!codes?.length || codes.length>maxGroup) return null
  return codes.map(symbol=>({
    id:`stock-${id}-${symbol}`, goal, name:'stock_quote', symbol,
    allowedSymbols:codes, groupId:id, dependsOn:[],
  }))
}

/** Extract only an unambiguous list of already supported read objects. */
export function stockReadGoals(question) {
  if (typeof question!=='string'||!question.trim()||question.length>240||uncertainClause.test(question)) return null
  const direct=stockGroup(question,1)
  if (direct) return direct.length>1?{targets:direct}:null
  // A compound request must be fully covered by the deterministic existing
  // parser. Any other or unresolved step means we cannot claim independence.
  const plan=executablePlan(question)
  if (!plan || plan.tasks.length!==plan.steps.length || plan.steps.some(step=>step.name!=='stock_quote'||step.blocked||step.condition||step.suffix)) return null
  const targets=[]
  for(const step of plan.steps) {
    const task=plan.tasks.find(task=>task.id===step.id)
    const group=task&&stockGroup(task.goal,step.id)
    if(!group)return null
    targets.push(...group)
  }
  if(targets.length<2||targets.length>maxGoals||new Set(targets.map(target=>target.symbol)).size!==targets.length)return null
  return {targets}
}

/** Manual ordinary current turn only; never infer a task from older context. */
export function stockReadGoalTurn(input) {
  if (!input || input.scheduled || input.automationRun || input.automationSeed || input.continuation
      || input.workbenchRound || input.workbenchNeedsClarify || input.reportFormats?.length || input.reportNeedsFormatChoice
      || input.materials !== undefined) return null
  return stockReadGoals(input.lastUserContent)
}

function requestedCodes(args) {
  if (!validToolArgs('stock_quote',args)) return null
  return exactCodes(args.symbols.trim().split(/[,，\s]+/u))
}

/** The actual invocation may cover a subset, but never an unrequested object. */
export function stockReadMatches(target,args) {
  if (target?.name!=='stock_quote'||typeof target.symbol!=='string'||!Array.isArray(target.allowedSymbols)
      || !target.allowedSymbols.includes(target.symbol)) return false
  const codes=requestedCodes(args)
  return Boolean(codes?.length&&codes.includes(target.symbol)&&codes.every(code=>target.allowedSymbols.includes(code)))
}

/** One verified quote object, or null if the receipt does not prove it. */
export function stockReadProof(target,receipt) {
  if (receipt?.name!=='stock_quote'||!stockReadMatches(target,receipt.args)||!Array.isArray(receipt.output?.quotes))return null
  const codes=requestedCodes(receipt.args)
  const matches=[]
  for (const quote of receipt.output.quotes) {
    if(typeof quote?.name!=='string'||!quote.name.trim())continue
    // Ask the existing delivery verifier against every explicitly requested
    // code. A provider's short suffix can denote multiple markets: never
    // assign one ambiguous quote to both objects. Other returned rows cannot
    // substitute for missing targets. Do not fabricate receipt values.
    const candidates=codes.filter(code=>readReceipt('stock_quote',{quotes:[quote]},{symbols:code},target.goal))
    if(candidates.includes(target.symbol)) {
      if(candidates.length!==1)return null
      matches.push(quote)
    }
  }
  return matches.length===1?{output:{quotes:[matches[0]]}}:null
}

// Group only the already explicitly requested symbols, once per original
// clause. Keep the existing multi-symbol tool request rather than increasing
// network calls by splitting one provider batch into separate requests.
export function stockReadGroups(request) {
  const groups=new Map()
  for(const target of request.targets) {
    if(!groups.has(target.groupId))groups.set(target.groupId,{id:target.groupId,name:'stock_quote',args:{symbols:target.allowedSymbols.join(',')}})
  }
  return [...groups.values()]
}

// Presentation uses only the same-object verified projection from the ledger.
// Missing/unknown rows never acquire a guessed price, currency or timestamp.
export function stockReadAnswer(request,ledger) {
  let completed=0
  const lines=request.targets.map(target=>{
    const goal=ledger.goals.find(item=>item.id===target.id)
    const quote=goal?.status==='done'?goal.evidence.output.quotes[0]:null
    if(!quote)return `${target.symbol}：${goal?.status==='unknown'?'本轮回执未能确认':'本轮未取得有效结果'}。`
    completed++
    const name=quote.name.trim()===target.symbol?target.symbol:`${target.symbol}（${quote.name}）`
    const currency=typeof quote.currency==='string'&&quote.currency.trim()?` ${quote.currency}`:''
    const observed=typeof quote.observedAt==='string'&&quote.observedAt.trim()?`，行情时间 ${quote.observedAt}`:''
    return `${name}：${quote.price}${currency}${observed}。`
  })
  const complete=completed===request.targets.length
  if(!complete)lines.push('结果不完整，无法确认所有指定行情对象。')
  return {text:lines.join('\n'),complete,completed,unknown:ledger.goals.some(goal=>goal.status==='unknown')}
}
