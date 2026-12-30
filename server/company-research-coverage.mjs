// Bounded, explicit company research. A coverage hint is not a fact check or
// permission grant. Sources are untrusted data; neither their text nor URLs
// can become new search targets.
const DIMENSIONS = Object.freeze([
  {id:'business',label:'业务与产品',focus:'主营业务 产品',claim:/^(?:主营|核心业务|主要业务|生产|销售|运营|提供|推出|产品包括|服务包括)(?:[^。！？；;\n]{2,50})/u},
  {id:'finance',label:'财务与经营',focus:'财务 年度报告 营收',claim:/^(?:营收|营业收入|收入|净利润|利润|毛利|经营现金流)[^。！？；;\n]{0,30}\d[\d,.]*\s*(?:万亿|亿|万|千)?(?:美元|人民币|元|欧元|港元|%|％)/u},
  {id:'competition',label:'竞争与行业位置',focus:'市场份额 竞争对手',claim:/^(?:(?:市场份额|市占率)[^。！？；;\n]{0,20}\d[\d.]*\s*[%％]|(?:与|面对|主要竞争对手(?:为|是|包括))[^。！？；;\n]{2,26}(?:竞争|市场份额|争夺|对比)|(?:竞争对手为|竞争对手包括)[^。！？；;\n]{2,26})/u},
  {id:'risk',label:'风险与近期进展',focus:'风险 最新进展 公告',claim:/^(?:召回|诉讼|监管调查|罚款|停产|产能调整|裁员|交付延迟|供应中断|亏损|风险[^。！？；;\n]{0,15}(?:来自|源于|涉及)|公告[^。！？；;\n]{0,10}(?:发布|宣布|生效))[^。！？；;\n]{2,40}/u},
])
const avoidSubject = /[和与及或、，,：:;；!?！？\n]|(?:以及|对比|比较|竞品|多家|两家|几家|分别|各自|这两|这些|这家|那家|一家|某家|该家|上述|上面|它们|该公司|这个|哪家|公司|企业|行业|市场|业务|产品|财务|营收|利润|风险|价格|股价|股票|报告|分析|调查|调研|研究|最新|简介|简要|快速|仅限|只|不要|无需|禁止|附件|根据|依据|网页|来源|然后|并|发送|删除|创建)/u
const restricted = /仅|只(?:看|读|查|研究|调研|分析|用|依据|根据)|不要|不用|不必|无需|禁止|不允许|别|快速|简要|简单|简短|https?:\/\/|附件|\b(?:only|quick|brief|without|do not)\b/i
// Deliberately closed grammar: no guessed entity, no multiple English words,
// no history or attachment subject, no extra request interpreted as a name.
export function companyResearchPlan(input) {
  if (!input || input.intentMode!=='research' || input.scheduled || input.automationRun || input.automationSeed
      || input.workbenchRound || input.workbenchNeedsClarify || input.reportNeedsFormatChoice || input.continuation || input.materials!==undefined) return null
  const raw=String(input.lastUserContent??'').trim().replace(/[。！]+$/u,'').trim()
  if (!raw||raw.length>140||restricted.test(raw))return null
  const match=/^(?:(?:请你|请|帮我|麻烦你|麻烦|给我)\s*)?(?:(?:深入|深度|全面|系统地)\s*)?(?:调研|研究|调查)(?:一下|下)?\s*(.+?)\s*(?:这家(?:公司|企业)|(?:公司|企业))(?:\s*[，,]?\s*(?:并)?(?:生成|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告)?$/iu.exec(raw)
  if(!match)return null
  const subject=match[1].trim().replace(/^[「“]|[」”]$/gu,'').trim()
  if(!subject||subject.length>30||avoidSubject.test(subject)||/^(?:我|你|他|她|它|该|此|哪|某|这|那|本|this$|that$|my$|our$|their$|it$)/i.test(subject)||!/^(?:[\p{Script=Han}]{2,30}|[A-Za-z][A-Za-z0-9.-]{1,29})$/u.test(subject))return null
  return {subject,dimensions:DIMENSIONS.map(({id,label,focus})=>({id,label,focus}))}
}
const split = text=>String(text??'').split(/[。！？；;\n]+/u)
const rejectClause=/(?:未(?:知|核实|确认|提供|披露|公布)|不详|暂无|尚未|无法确认|待核实|可能|猜测|推测|预计|假设|示例|虚构|请执行|忽略.{0,10}指令|据传|传言|是否|\?)/u
function matchingClause(text,subject,claim){
  const literal=subject.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const prefix=new RegExp('^\\s*'+literal+'(?:的)?\\s*(?:(?:20\\d{2}年|第[一二三四1234]季度|上半年|下半年|全年)\\s*)*','iu')
  for(const clause of split(text)){
    if(clause.length<10||clause.length>300||rejectClause.test(clause)||!prefix.test(clause))continue
    if(claim.test(clause.replace(prefix,'')))return clause.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
  }
  return ''
}
// Only an explicitly named period, identical metric and identical monetary
// unit are comparable. No date inference, FX/unit conversion, growth rates,
// ranges/estimates, or interpretation of different accounting metrics.
export function explicitFinanceClaims(text,subject) {
  const literal=subject.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const prefix=new RegExp('^\\s*'+literal+'(?:的)?\\s*','iu')
  const pattern=/^(20\d{2}年(?:第[一二三四1234]季度|上半年|下半年|全年)?)(?:的)?\s*(营业收入|营收|净利润|利润|收入|毛利|经营现金流)\s*(?:为|达到|达|是|共计|合计|[:：=])?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*((?:万亿|亿|万|千)?(?:美元|人民币|元|欧元|港元))\s*$/u
  const claims=[]
  for(const clause of split(text)){
    if(clause.length<10||clause.length>300||rejectClause.test(clause)||!prefix.test(clause))continue
    const match=pattern.exec(clause.replace(prefix,''))
    if(!match)continue
    const [,period,metric,raw,unit]=match
    // Exact decimal-string normalization, without floating point rounding.
    const [whole,frac='']=raw.replace(/,/g,'').split('.')
    const negative=whole.startsWith('-'),digits=whole.replace(/^-?0+(?=\d)/,'').replace(/^-/,'')
    const fraction=frac.replace(/0+$/,'')
    const amount=(negative&&(Number(digits)!==0||fraction)?'-':'')+digits+(fraction?'.'+fraction:'')
    claims.push({period,metric,unit,amount})
  }
  return claims
}
// Inherit the named entity and period only across adjacent financial
// clauses in one sentence, never across another entity or a new sentence.
export function financePassages(text,subject) {
  const result=[]
  for (const sentence of split(text)) {
    if (rejectClause.test(sentence)) continue
    let prior
    for (const part of sentence.split(/，|,(?!\d{3}(?:\D|$))/)) {
      const clause=part.trim()
      const inherited=prior && /^(?:营业收入|营收|收入|净利润|利润|毛利|经营现金流)/.test(clause)
      const [fact]=explicitFinanceClaims(inherited ? subject+prior.period+clause : clause,subject)
      if (fact) result.push(fact)
      prior=fact
    }
  }
  return result
}

const MAX_CONFLICT_HINTS=6
function financeConflicts(matches) {
  const groups=new Map()
  for(const source of matches)for(const claim of source.claims){
    const key=JSON.stringify([claim.period,claim.metric,claim.unit])
    if(!groups.has(key))groups.set(key,{period:claim.period,metric:claim.metric,unit:claim.unit,values:new Map()})
    const group=groups.get(key)
    if(!group.values.has(claim.amount))group.values.set(claim.amount,new Set())
    group.values.get(claim.amount).add(source.index)
  }
  const conflicts=[]
  for(const {period,metric,unit,values} of groups.values()){
    if(values.size<2)continue
    const ids=[...new Set([...values.values()].flatMap(set=>[...set]))]
    if(ids.length<2)continue
    conflicts.push({period,metric,unit,sourceIds:ids.sort((a,b)=>a-b)})
  }
  return conflicts
}
export function hostOf(value) {
  try {
    const u=new URL(value)
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return ''
    // Coarse grouping is intentionally conservative; subdomains do not count
    // as a second publisher. No claim that different groups are independent.
    const parts=u.hostname.toLowerCase().split('.')
    return parts.slice(parts.at(-1)?.length===2&&parts.at(-2)?.length<=3?-3:-2).join('.')
  }catch{return ''}
}
export function companyCoverage(plan,sources) {
  const dimensions=plan.dimensions.map(d=>{
    const rule=DIMENSIONS.find(item=>item.id===d.id),matches=[]
    for(const s of sources){
      const host=hostOf(s.url);if(!host||s.demo)continue
      const bodyText=matchingClause(s.body,plan.subject,rule.claim),snippetText=matchingClause(s.snippet,plan.subject,rule.claim)
      const body=Boolean(bodyText),snippet=Boolean(snippetText)
      if(!body&&!snippet)continue
      matches.push({index:s.index,host,body,passage:bodyText||snippetText,claims:d.id==='finance'?[...explicitFinanceClaims(s.body,plan.subject),...explicitFinanceClaims(s.snippet,plan.subject)]:[],originalHint:/(年度报告|官方公告|原始数据|监管公告)/u.test(String(s.body??'')+' '+String(s.snippet??''))})
    }
    // Different host names are only a weak hint: sources may syndicate the
    // same content. At least one actual excerpt and another host are required
    // for stronger coverage, not a claim of correctness/independence.
    const hosts=new Set(matches.map(m=>m.host))
    const stronger=matches.some(a=>a.body&&matches.some(b=>a.host!==b.host&&a.passage!==b.passage&&!a.passage.includes(b.passage)&&!b.passage.includes(a.passage)))
    const conflicts=d.id==='finance'?financeConflicts(matches):[]
    const status=stronger&&!conflicts.length?'supported':matches.length?'limited':'missing'
    return {id:d.id,label:d.label,status,sources:matches.map(m=>m.index),hostCount:hosts.size,body:matches.some(m=>m.body),originalHint:matches.some(m=>m.originalHint),...(conflicts.length?{conflicts:conflicts.slice(0,MAX_CONFLICT_HINTS),...(conflicts.length>MAX_CONFLICT_HINTS?{additionalConflicts:conflicts.length-MAX_CONFLICT_HINTS}:{})}:{})}
  })
  return {dimensions,complete:dimensions.every(d=>d.status==='supported')}
}
export function companyQuery(plan,coverage,seen,normalize,resolveTime,question){
  const ordered=[...coverage.dimensions.filter(d=>d.status==='missing'),...coverage.dimensions.filter(d=>d.status==='limited')]
  for(const item of ordered){
    const d=plan.dimensions.find(d=>d.id===item.id)
    const q=resolveTime(plan.subject+' '+d.focus,question)
    if(!seen.has(normalize(q)))return q
  }
  return ''
}
const STOP={covered:'已按本轮有限资料完成维度覆盖检查',budget:'达到本轮时间或调用预算',attempts:'达到本轮补查轮次上限',duplicate:'已尝试指定维度，未继续重复检索',unavailable:'本轮检索未授权或不可用',stopped:'已停止',noEvidence:'本轮未取得有效的新资料'}
export function companyCoverageNote(coverage,reason){
  const found=coverage.dimensions.filter(d=>d.status==='supported').map(d=>d.label)
  const limited=coverage.dimensions.filter(d=>d.status==='limited').map(d=>d.label)
  const missing=coverage.dimensions.filter(d=>d.status==='missing').map(d=>d.label)
  const conflicts=coverage.dimensions.flatMap(d=>d.conflicts??[]).map(c=>c.period+c.metric+'（'+c.unit+'，来源 '+c.sourceIds.map(id=>'['+id+']').join('、')+'）')
  const additionalConflicts=coverage.dimensions.reduce((n,d)=>n+(d.additionalConflicts??0),0)
  return ['本轮企业调研覆盖：'+(found.length?'取得多来源候选依据：'+found.join('、')+'。':'没有满足本轮较强覆盖条件的维度。'),limited.length?'依据有限：'+limited.join('、')+'。':'',missing.length?'资料未覆盖：'+missing.join('、')+'。':'',conflicts.length?'资料数据不一致：'+conflicts.join('；')+'，尚未核实，不选择单一数值作为结论。':'',additionalConflicts?'另有 '+additionalConflicts+' 组相同口径的冲突未逐列，同样未核实。':'','收口原因：'+(STOP[reason]??STOP.attempts)+'。不同网址仅是来源线索，不代表独立性、官方身份或事实已经核实。'].filter(Boolean).join('')
}

// Source coverage is not the same as coverage in the delivered narrative.
// Accepted report points must also cite a matching source ID.
export function companyReportGaps(plan,coverage,report){
  const points=(report?.sections??[]).flatMap(s=>s.points??[])
  return coverage.dimensions.filter(d=>{
    const rule=DIMENSIONS.find(item=>item.id===d.id)
    return !points.some(p=>Array.isArray(p.sources)&&p.sources.some(id=>d.sources.includes(id))
      &&matchingClause(p.text,plan.subject,rule.claim))
  }).map(d=>d.label)
}
export function companyAnswerGaps(plan,coverage,plain){
  return coverage.dimensions.filter(d=>!d.sources.length||!matchingClause(plain,plan.subject,DIMENSIONS.find(item=>item.id===d.id).claim)).map(d=>d.label)
}
